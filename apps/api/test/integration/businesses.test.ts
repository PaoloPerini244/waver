import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { withTenant } from '../../src/db/tenant.ts';
import { createMemoryStorage } from '../../src/modules/files/storage.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
const mails = createMemoryMailSender();
const storage = createMemoryStorage();
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({ db, queue, mails, storage });
  for (const [name, handler] of Object.entries(built.jobHandlers)) {
    await queue.register(name, handler);
  }
  app = built.app;
});

afterAll(async () => {
  await queue.stop();
  await db.destroy();
});

const password = 'una clave bien larga';
const newEmail = () => `persona-${randomUUID()}@example.com`;
const newSlug = () => `negocio-${randomUUID().slice(0, 8)}`;

async function tokenSentTo(email: string, path: string) {
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes(path));
  if (!mail) throw new Error(`No llegó el mail con ${path} a ${email}`);
  const token = /token=([\w-]+)/.exec(mail.text)?.[1];
  if (!token) throw new Error('El mail no trae el token');
  return token;
}

/**
 * Persona con sesión. La sesión empieza al confirmar el mail; `verified: false` simula una sesión
 * de antes de ese cambio, con el mail sin confirmar.
 */
async function person({ verified = true, email = newEmail() } = {}) {
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/register').send({ name: 'Persona', email, password }).expect(202);
  const token = await tokenSentTo(email, '/verificar-mail');
  await agent.post('/api/v1/auth/verify-email').send({ token }).expect(200);
  if (!verified) {
    await db
      .updateTable('users')
      .set({ email_verified_at: null })
      .where('email', '=', email)
      .execute();
  }
  return { agent, email };
}

async function businessOwner() {
  const owner = await person();
  const slug = newSlug();
  const res = await owner.agent
    .post('/api/v1/businesses')
    .send({ name: 'Peluquería Centro', slug, timezone: 'America/Argentina/Cordoba' })
    .expect(201);
  const id = res.body.business.id as string;
  return { ...owner, id, slug, base: `/api/v1/businesses/${id}` };
}

describe('crear un negocio', () => {
  it('exige el mail confirmado', async () => {
    const { agent } = await person({ verified: false });
    const res = await agent.post('/api/v1/businesses').send({ name: 'X', slug: newSlug() });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('quien lo crea queda como administrador y lo ve en /me', async () => {
    const { agent, id, slug } = await businessOwner();
    const me = await agent.get('/api/v1/me').expect(200);
    expect(me.body.businesses).toEqual([
      { businessId: id, name: 'Peluquería Centro', slug, role: 'ADMIN' },
    ]);
    const detail = await agent.get(`/api/v1/businesses/${id}`).expect(200);
    expect(detail.body.role).toBe('ADMIN');
    expect(detail.body.business.timezone).toBe('America/Argentina/Cordoba');
  });

  it('rechaza enlaces reservados o ya usados', async () => {
    const { agent, slug } = await businessOwner();
    const reserved = await agent.post('/api/v1/businesses').send({ name: 'X', slug: 'admin' });
    expect(reserved.status).toBe(422);
    const taken = await agent.post('/api/v1/businesses').send({ name: 'X', slug });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('SLUG_TAKEN');
  });
});

describe('configurar el negocio', () => {
  it('un administrador configura un negocio completo', async () => {
    const { agent, base, slug } = await businessOwner();

    await agent
      .patch(base)
      .send({
        address: 'San Martín 123',
        phone: '351 555 1234',
        bookingInfoText: 'Llegá 5 minutos antes.',
        infoText: '# Formas de pago\nEfectivo y transferencia.',
      })
      .expect(200)
      .expect((res) =>
        expect(res.body.infoText).toBe('# Formas de pago\nEfectivo y transferencia.'),
      );

    // Reglas de reserva y cobro: la seña necesita tipo, valor y datos de transferencia.
    const incomplete = await agent.patch(`${base}/settings`).send({ paymentMode: 'DEPOSIT' });
    expect(incomplete.status).toBe(422);
    const settings = await agent
      .patch(`${base}/settings`)
      .send({
        minNoticeMinutes: 120,
        slotIntervalMinutes: 30,
        paymentMode: 'DEPOSIT',
        depositKind: 'PERCENT',
        depositValue: 30,
        transferAlias: 'peluqueria.centro',
        transferHolder: 'Ana Pérez',
      })
      .expect(200);
    expect(settings.body).toMatchObject({
      paymentMode: 'DEPOSIT',
      depositValue: 30,
      minNoticeMinutes: 120,
    });

    // Servicios, recursos y qué hace cada uno.
    const cut = await agent
      .post(`${base}/services`)
      .send({ name: 'Corte', durationMinutes: 30, bufferAfterMinutes: 10, priceCents: 800000 })
      .expect(201);
    const color = await agent
      .post(`${base}/services`)
      .send({ name: 'Color', durationMinutes: 90, bufferBeforeMinutes: 5 })
      .expect(201);
    const chair = await agent.post(`${base}/resources`).send({ name: 'Ana' }).expect(201);
    const resources = await agent
      .put(`${base}/resources/${chair.body.id}/services`)
      .send({ serviceIds: [cut.body.id, color.body.id] })
      .expect(200);
    expect(resources.body.serviceIds).toHaveLength(2);

    // Horario semanal con dos tramos el lunes; tramos que se pisan, no.
    const weekly = {
      rules: [
        { weekday: 1, startTime: '09:00', endTime: '13:00' },
        { weekday: 1, startTime: '16:00', endTime: '20:00' },
        { weekday: 2, startTime: '09:00', endTime: '18:00' },
      ],
    };
    await agent.put(`${base}/resources/${chair.body.id}/availability`).send(weekly).expect(200);
    const saved = await agent.get(`${base}/resources/${chair.body.id}/availability`).expect(200);
    expect(saved.body).toEqual(weekly);
    const overlap = await agent.put(`${base}/resources/${chair.body.id}/availability`).send({
      rules: [
        { weekday: 3, startTime: '09:00', endTime: '13:00' },
        { weekday: 3, startTime: '12:00', endTime: '14:00' },
      ],
    });
    expect(overlap.status).toBe(422);

    // Bloqueos del negocio y del recurso.
    await agent
      .post(`${base}/time-off`)
      .send({
        resourceId: null,
        startsAt: '2027-01-01T00:00:00-03:00',
        endsAt: '2027-01-02T00:00:00-03:00',
        reason: 'Año nuevo',
      })
      .expect(201);
    await agent
      .post(`${base}/time-off`)
      .send({
        resourceId: chair.body.id,
        startsAt: '2027-02-10T09:00:00-03:00',
        endsAt: '2027-02-20T20:00:00-03:00',
      })
      .expect(201);
    const timeOff = await agent.get(`${base}/time-off?from=2026-12-01T00:00:00Z`).expect(200);
    expect(timeOff.body.data).toHaveLength(2);

    // Campos personalizados.
    await agent
      .post(`${base}/custom-fields`)
      .send({
        label: '¿Largo del pelo?',
        type: 'SELECT',
        options: ['Corto', 'Largo'],
        required: true,
      })
      .expect(201);
    const badField = await agent
      .post(`${base}/custom-fields`)
      .send({ label: 'X', type: 'TEXT', options: ['a'] });
    expect(badField.status).toBe(422);

    // Archivar un servicio: deja de verse en la página pública.
    await agent.post(`${base}/services/${color.body.id}/archive`).expect(204);
    const services = await agent.get(`${base}/services`).expect(200);
    expect(
      services.body.data.find((s: { id: string }) => s.id === color.body.id).archivedAt,
    ).not.toBeNull();

    const page = await request(app).get(`/api/v1/public/businesses/${slug}`).expect(200);
    expect(page.headers['cache-control']).toContain('public');
    expect(page.body.business).toMatchObject({
      name: 'Peluquería Centro',
      bookingInfoText: 'Llegá 5 minutos antes.',
    });
    // La información para el chat es del bot: la página pública no la devuelve.
    expect(page.body.business).not.toHaveProperty('infoText');
    expect(page.body.services.map((s: { name: string }) => s.name)).toEqual(['Corte']);
    expect(page.body.services[0]).toMatchObject({ priceCents: 800000, bufferAfterMinutes: 10 });
    expect(page.body.resources).toEqual([
      { id: chair.body.id, name: 'Ana', serviceIds: expect.any(Array) },
    ]);
    expect(page.body.customFields[0]).toMatchObject({
      type: 'SELECT',
      options: ['Corto', 'Largo'],
    });
  });

  it('el enlace viejo redirige con 302 al nuevo', async () => {
    const { agent, base, slug } = await businessOwner();
    const next = newSlug();
    await agent.patch(base).send({ slug: next }).expect(200);
    const old = await request(app).get(`/api/v1/public/businesses/${slug}`).expect(302);
    expect(old.headers.location).toBe(`/api/v1/public/businesses/${next}`);
    // Nadie más puede quedarse con el enlace viejo.
    const other = await person();
    const res = await other.agent.post('/api/v1/businesses').send({ name: 'Otro', slug });
    expect(res.body.error.code).toBe('SLUG_TAKEN');
  });

  it('sube la foto: verifica la firma, la re-codifica y la publica', async () => {
    const { agent, base } = await businessOwner();
    const png = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#1677ff' },
    })
      .png()
      .toBuffer();
    const upload = await agent
      .post(`${base}/photo/upload-url`)
      .send({ contentType: 'image/png', sizeBytes: png.length })
      .expect(201);
    const key = new URL(upload.body.uploadUrl).pathname.replace('/upload/private/', '');
    await storage.put('private', key, png, 'image/png');
    const done = await agent.post(`${base}/photo`).send({ fileId: upload.body.fileId }).expect(200);
    expect(done.body.photoUrl).toMatch(/\/business-photos\/.+\.webp$/);
    const publicKey = `public/${new URL(done.body.photoUrl).pathname.slice(1)}`;
    const stored = storage.objects.get(publicKey);
    expect(stored && (await sharp(stored).metadata()).format).toBe('webp');
    expect(storage.objects.has(`private/${key}`)).toBe(false);

    // Algo que no es imagen se rechaza y se borra.
    const fake = await agent
      .post(`${base}/photo/upload-url`)
      .send({ contentType: 'image/png', sizeBytes: 20 })
      .expect(201);
    const fakeKey = new URL(fake.body.uploadUrl).pathname.replace('/upload/private/', '');
    await storage.put('private', fakeKey, Buffer.from('<svg onload=alert(1)>'), 'image/png');
    await agent.post(`${base}/photo`).send({ fileId: fake.body.fileId }).expect(422);
    expect(storage.objects.has(`private/${fakeKey}`)).toBe(false);
  });
});

describe('miembros e invitaciones', () => {
  it('invita a un empleado, que acepta y solo hace lo que su rol permite', async () => {
    const owner = await businessOwner();
    const chair = await owner.agent
      .post(`${owner.base}/resources`)
      .send({ name: 'Silla 2' })
      .expect(201);
    const other = await owner.agent
      .post(`${owner.base}/resources`)
      .send({ name: 'Silla 3' })
      .expect(201);
    const employeeEmail = newEmail();

    const invitation = await owner.agent
      .post(`${owner.base}/invitations`)
      .send({ email: employeeEmail, role: 'STAFF', resourceId: chair.body.id })
      .expect(201);
    const pending = await owner.agent.get(`${owner.base}/invitations`).expect(200);
    expect(pending.body.data.map((i: { id: string }) => i.id)).toEqual([invitation.body.id]);
    const token = await tokenSentTo(employeeEmail, '/invitacion');

    // Otra cuenta no la puede usar.
    const intruder = await person();
    const stolen = await intruder.agent.post('/api/v1/invitations/accept').send({ token });
    expect(stolen.status).toBe(403);

    const employee = await person({ email: employeeEmail });
    const accepted = await employee.agent
      .post('/api/v1/invitations/accept')
      .send({ token })
      .expect(200);
    expect(accepted.body).toMatchObject({ businessId: owner.id, role: 'STAFF' });
    await employee.agent.post('/api/v1/invitations/accept').send({ token }).expect(404);

    const members = await owner.agent.get(`${owner.base}/members`).expect(200);
    expect(members.body.data).toHaveLength(2);

    // Empleado: ve el catálogo, no lo configura; bloquea solo su recurso.
    const base = owner.base;
    await employee.agent.get(`${base}/services`).expect(200);
    await employee.agent
      .post(`${base}/services`)
      .send({ name: 'X', durationMinutes: 10 })
      .expect(403);
    await employee.agent.patch(`${base}/settings`).send({ maxAdvanceDays: 10 }).expect(403);
    await employee.agent.get(`${base}/members`).expect(403);
    const range = { startsAt: '2027-03-01T09:00:00-03:00', endsAt: '2027-03-01T13:00:00-03:00' };
    await employee.agent
      .post(`${base}/time-off`)
      .send({ ...range, resourceId: chair.body.id })
      .expect(201);
    await employee.agent
      .post(`${base}/time-off`)
      .send({ ...range, resourceId: other.body.id })
      .expect(403);
    await employee.agent
      .post(`${base}/time-off`)
      .send({ ...range, resourceId: null })
      .expect(403);

    // El único administrador no se puede archivar ni pasar a empleado.
    const me = await owner.agent.get('/api/v1/me').expect(200);
    const ownerId = me.body.user.id as string;
    const self = await owner.agent.post(`${base}/members/${ownerId}/archive`);
    expect(self.body.error.code).toBe('LAST_ADMIN');
    await owner.agent.patch(`${base}/members/${ownerId}`).send({ role: 'STAFF' }).expect(409);

    // Archivado, el empleado pierde el acceso.
    const employeeId = (await employee.agent.get('/api/v1/me')).body.user.id as string;
    await owner.agent.post(`${base}/members/${employeeId}/archive`).expect(204);
    await employee.agent.get(`${base}/services`).expect(404);
  });

  it('audita invitaciones, miembros y cambios de cobro', async () => {
    const owner = await businessOwner();
    const { agent, base } = owner;
    const chair = await agent.post(`${base}/resources`).send({ name: 'Silla 2' }).expect(201);
    const email = newEmail();
    const revoked = await agent
      .post(`${base}/invitations`)
      .send({ email: newEmail(), role: 'STAFF', resourceId: chair.body.id })
      .expect(201);
    await agent.delete(`${base}/invitations/${revoked.body.id}`).expect(204);
    await agent
      .post(`${base}/invitations`)
      .send({ email, role: 'STAFF', resourceId: chair.body.id })
      .expect(201);
    const token = await tokenSentTo(email, '/invitacion');
    const employee = await person({ email });
    await employee.agent.post('/api/v1/invitations/accept').send({ token }).expect(200);
    const employeeId = (await employee.agent.get('/api/v1/me')).body.user.id as string;
    await agent.patch(`${base}/members/${employeeId}`).send({ role: 'ADMIN' }).expect(204);
    await agent.post(`${base}/members/${employeeId}/archive`).expect(204);
    await agent
      .patch(`${base}/settings`)
      .send({
        paymentMode: 'FULL',
        transferAlias: 'turnok.alias',
        transferHolder: 'Ana Pérez',
      })
      .expect(200);
    // Lo que no es de cobro no se audita.
    await agent.patch(`${base}/settings`).send({ maxAdvanceDays: 30 }).expect(200);

    const log = await agent.get(`${base}/audit-log`).expect(200);
    const entries = log.body.data as { action: string; data: Record<string, unknown> }[];
    expect(entries.map((e) => e.action)).toEqual([
      'settings.payment_updated',
      'member.archived',
      'member.updated',
      'invitation.accepted',
      'invitation.created',
      'invitation.revoked',
      'invitation.created',
    ]);
    expect(entries[0]?.data.changes).toMatchObject({
      paymentMode: { from: 'NONE', to: 'FULL' },
      transferAlias: { from: null, to: 'turnok.alias' },
    });
    expect(entries[2]?.data.changes).toEqual({ role: { from: 'STAFF', to: 'ADMIN' } });
  });
});

describe('aislamiento entre negocios', () => {
  it('un negocio no ve ni toca datos de otro', async () => {
    const a = await businessOwner();
    const b = await businessOwner();
    const service = await a.agent
      .post(`${a.base}/services`)
      .send({ name: 'Corte', durationMinutes: 30 })
      .expect(201);
    const bResource = await b.agent.post(`${b.base}/resources`).send({ name: 'B' }).expect(201);

    // Capa 1, la API: lo ajeno responde 404, como si no existiera.
    await b.agent.get(a.base).expect(404);
    await b.agent.get(`${a.base}/services`).expect(404);
    await b.agent.patch(`${b.base}/services/${service.body.id}`).send({ name: 'Mío' }).expect(404);
    await b.agent.post(`${b.base}/services/${service.body.id}/archive`).expect(404);
    await b.agent
      .put(`${b.base}/resources/${bResource.body.id}/services`)
      .send({ serviceIds: [service.body.id] })
      .expect(422);

    // Capa 2, RLS en Postgres: aunque el código se equivoque de negocio, la base no lo deja.
    const userB = (await b.agent.get('/api/v1/me')).body.user.id as string;
    const tenantB = { businessId: b.id, userId: userB };
    const seen = await withTenant(db, tenantB, (trx) =>
      trx.selectFrom('services').select('id').where('business_id', '=', a.id).execute(),
    );
    expect(seen).toEqual([]);
    const changed = await withTenant(db, tenantB, (trx) =>
      trx
        .updateTable('services')
        .set({ name: 'Hackeado' })
        .where('id', '=', service.body.id)
        .executeTakeFirst(),
    );
    expect(changed.numUpdatedRows).toBe(0n);
    await expect(
      withTenant(db, tenantB, (trx) =>
        trx
          .insertInto('services')
          .values({ business_id: a.id, name: 'Intruso', duration_minutes: 10 })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);

    const own = await a.agent.get(`${a.base}/services`).expect(200);
    expect(own.body.data.map((s: { name: string }) => s.name)).toEqual(['Corte']);
  });
});
