import { randomUUID } from 'node:crypto';
import {
  platformAuditRowSchema,
  platformBusinessRowSchema,
  platformBusinessSchema,
  platformOperationSchema,
  platformPageSchema,
  platformPrivacySchema,
  platformSecuritySchema,
  platformSummarySchema,
  platformUserRowSchema,
} from '@waver/shared';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { stepAt, totpCode } from '../../src/modules/accounts/totp.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, cronSecret, logger } from './harness.ts';

// Panel de la plataforma (Hito 17). Corre contra el Postgres temporal del CI, con turnok_api.
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
const mails = createMemoryMailSender();
let clock = Date.now();
const now = () => new Date(clock);
const nextCode = (secret: string) => {
  clock += 30_000;
  return totpCode(secret, stepAt(now()));
};
const adminEmail = `plataforma-${randomUUID()}@example.com`;
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];
/** Sesión del administrador de la plataforma, con segundo factor (la abre el primer describe). */
let admin: ReturnType<typeof request.agent>;

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({ db, queue, mails, now, platformAdmins: [adminEmail] });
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

/** Cuenta confirmada con la sesión abierta en `agent`. */
async function person(email = `plataforma-otro-${randomUUID()}@example.com`) {
  await request(app).post('/api/v1/auth/register').send({ name: 'Ana', email, password });
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes('/verificar-mail'));
  const token = /token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
  return { email, agent };
}

async function enableMfa(agent: ReturnType<typeof request.agent>) {
  const setup = await agent.post('/api/v1/me/mfa/setup').send({ password });
  const { secret } = setup.body as { secret: string };
  const res = await agent.post('/api/v1/me/mfa/enable').send({ code: nextCode(secret) });
  expect(res.status).toBe(200);
}

function expectHidden(res: request.Response) {
  expect(res.status).toBe(404);
  expect(res.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
}

describe('quién entra al panel de la plataforma', () => {
  it('sin sesión: 404, como si no existiera', async () => {
    expectHidden(await request(app).get('/api/v1/platform/summary'));
    expectHidden(await request(app).get('/api/v1/platform/no-existe'));
  });

  it('administrador de un negocio con segundo factor: 404 y /me no nombra el panel', async () => {
    const { agent } = await person();
    await enableMfa(agent);
    const created = await agent.post('/api/v1/businesses').send({
      name: 'Negocio ajeno',
      slug: `ajeno-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Cordoba',
    });
    expect(created.status).toBe(201);
    expectHidden(await agent.get('/api/v1/platform/summary'));
    expect((await agent.get('/api/v1/me')).body).not.toHaveProperty('platformAdmin');
  });

  it('cuenta de la demo (exenta del segundo factor): 404', async () => {
    const { email, agent } = await person();
    await db.updateTable('users').set({ mfa_exempt: true }).where('email', '=', email).execute();
    expectHidden(await agent.get('/api/v1/platform/summary'));
  });

  it('el administrador sin segundo factor: MFA_REQUIRED; con él, ve el resumen', async () => {
    const { agent } = await person(adminEmail);
    expect((await agent.get('/api/v1/me')).body).toMatchObject({ platformAdmin: true });
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ required: true });
    const blocked = await agent.get('/api/v1/platform/summary');
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: { code: 'MFA_REQUIRED' } });

    await enableMfa(agent);
    admin = agent;
    const res = await agent.get('/api/v1/platform/summary');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const summary = platformSummarySchema.parse(res.body);
    expect(summary.users.total).toBeGreaterThanOrEqual(3);
    expect(summary.users.mfa).toBeGreaterThanOrEqual(2);
    expect(summary.businesses.active).toBeGreaterThanOrEqual(1);
    expect(summary.trend).toHaveLength(30);
    // Solo conteos: ningún mail ni nombre en la respuesta.
    expect(JSON.stringify(res.body)).not.toMatch(/@|Ana/);

    // Cada lectura queda en la auditoría de la plataforma.
    const views = await db
      .selectFrom('platform_audit_log')
      .innerJoin('users', 'users.id', 'platform_audit_log.actor_user_id')
      .select(['action', 'platform_audit_log.data'])
      .where('users.email', '=', adminEmail)
      .execute();
    expect(views).toEqual([{ action: 'platform.view', data: { section: 'summary' } }]);

    // Nada que cambie datos.
    expectHidden(await agent.post('/api/v1/platform/summary').send({}));
    expectHidden(await agent.delete('/api/v1/platform/summary'));
  });
});

describe('negocios y cuentas (Hito 18)', () => {
  const slug = `listado-${randomUUID().slice(0, 8)}`;
  const phone = '1155559876';
  let ownerEmail: string;
  let businessId: string;
  let ownerAgent: ReturnType<typeof request.agent>;

  beforeAll(async () => {
    const owner = await person();
    ownerEmail = owner.email;
    ownerAgent = owner.agent;
    await enableMfa(owner.agent);
    const created = await owner.agent.post('/api/v1/businesses').send({
      name: 'Peluquería Listada',
      slug,
      timezone: 'America/Argentina/Buenos_Aires',
    });
    expect(created.status).toBe(201);
    businessId = (created.body as { business: { id: string } }).business.id;
    await db.updateTable('users').set({ phone }).where('email', '=', ownerEmail).execute();
  });

  it('lista negocios con búsqueda y conteos, sin datos personales de más', async () => {
    const res = await admin.get(`/api/v1/platform/businesses?query=${slug.toUpperCase()}`);
    expect(res.status).toBe(200);
    const { data, nextCursor } = platformPageSchema(platformBusinessRowSchema).parse(res.body);
    expect(nextCursor).toBeNull();
    expect(data).toEqual([
      expect.objectContaining({ id: businessId, slug, ownerEmail, members: 1, archived: false }),
    ]);
    expect(JSON.stringify(res.body)).not.toContain(phone);
    // Por el mail del dueño también aparece.
    const byOwner = await admin.get(`/api/v1/platform/businesses?query=${ownerEmail}`);
    expect((byOwner.body as { data: { id: string }[] }).data.map((b) => b.id)).toEqual([
      businessId,
    ]);
  });

  it('pagina por cursor sin repetir filas y rechaza cursores inválidos', async () => {
    const first = await admin.get('/api/v1/platform/businesses?limit=1');
    const page1 = platformPageSchema(platformBusinessRowSchema).parse(first.body);
    expect(page1.data).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const second = await admin.get(
      `/api/v1/platform/businesses?limit=1&cursor=${encodeURIComponent(page1.nextCursor ?? '')}`,
    );
    const page2 = platformPageSchema(platformBusinessRowSchema).parse(second.body);
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
    expect((await admin.get('/api/v1/platform/users?cursor=x')).status).toBe(422);
    expect((await admin.get('/api/v1/platform/businesses?limit=500')).status).toBe(422);
  });

  it('detalle de un negocio con su equipo y conteos; lo que no existe, 404', async () => {
    const res = await admin.get(`/api/v1/platform/businesses/${businessId}`);
    expect(res.status).toBe(200);
    const business = platformBusinessSchema.parse(res.body);
    expect(business).toMatchObject({ id: businessId, slug, counts: { customers: 0 } });
    expect(business.members).toEqual([
      { email: ownerEmail, role: 'admin', mfa: true, archived: false },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(phone);
    expectHidden(await admin.get(`/api/v1/platform/businesses/${randomUUID()}`));
    expectHidden(await admin.get('/api/v1/platform/businesses/no-es-un-id'));
  });

  it('lista cuentas con sus negocios, sin teléfono ni secretos', async () => {
    const res = await admin.get(`/api/v1/platform/users?query=${encodeURIComponent(ownerEmail)}`);
    expect(res.status).toBe(200);
    const { data } = platformPageSchema(platformUserRowSchema).parse(res.body);
    expect(data).toEqual([
      expect.objectContaining({
        email: ownerEmail,
        verified: true,
        mfa: true,
        businesses: [{ id: businessId, name: 'Peluquería Listada', role: 'admin' }],
      }),
    ]);
    expect(data[0]?.lastSeenAt).not.toBeNull();
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(phone);
    expect(body).not.toMatch(/password|totp|secret|hash/i);
  });

  it('cada lectura queda en la auditoría con la sección y los filtros', async () => {
    const views = await db
      .selectFrom('platform_audit_log')
      .innerJoin('users', 'users.id', 'platform_audit_log.actor_user_id')
      .select('platform_audit_log.data')
      .where('users.email', '=', adminEmail)
      .execute();
    const data = views.map((v) => v.data);
    expect(data).toContainEqual({ section: 'businesses', query: slug.toUpperCase() });
    expect(data).toContainEqual({ section: 'business', businessId });
    expect(data).toContainEqual({ section: 'users', query: ownerEmail });
  });

  it('para el dueño del negocio (y sin sesión) las listas no existen', async () => {
    expectHidden(await ownerAgent.get('/api/v1/platform/users'));
    expectHidden(await ownerAgent.get(`/api/v1/platform/businesses/${businessId}`));
    expectHidden(await request(app).get(`/api/v1/platform/businesses/${businessId}`));
  });
});

describe('seguridad, auditoría, operación y privacidad (Hito 19)', () => {
  let victim: { email: string; agent: ReturnType<typeof request.agent> };
  let noMfaOwner: string;
  let businessId: string;

  beforeAll(async () => {
    victim = await person();
    // Un login fallido de una cuenta que existe.
    const failed = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: victim.email, password: 'no es esta clave' });
    expect(failed.status).toBe(401);
    // Un administrador de negocio que después apagó el segundo factor.
    const owner = await person();
    noMfaOwner = owner.email;
    await enableMfa(owner.agent);
    const created = await owner.agent.post('/api/v1/businesses').send({
      name: 'Taller Sin Factor',
      slug: `sin-factor-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Buenos_Aires',
    });
    expect(created.status).toBe(201);
    businessId = (created.body as { business: { id: string } }).business.id;
    await db
      .updateTable('users')
      .set({ totp_enabled_at: null })
      .where('email', '=', noMfaOwner)
      .execute();
  });

  it('seguridad: logins fallidos, cambios de seguridad y administradores sin segundo factor', async () => {
    const res = await admin.get('/api/v1/platform/security');
    expect(res.status).toBe(200);
    const security = platformSecuritySchema.parse(res.body);
    expect(security.counts.loginFailed7d).toBeGreaterThanOrEqual(1);
    expect(security.counts.securityChanges7d).toBeGreaterThanOrEqual(1);
    expect(security.recent).toContainEqual(
      expect.objectContaining({ kind: 'login.failed', email: victim.email }),
    );
    expect(security.recent).toContainEqual(
      expect.objectContaining({ kind: 'security.mfa_enabled', email: adminEmail }),
    );
    expect(security.adminsWithoutMfa).toContainEqual({ email: noMfaOwner, businesses: 1 });
    // Sin IP ni la contraseña probada.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('no es esta clave');
    expect(body).not.toMatch(/"ip"|127\.0\.0\.1|::1/);
  });

  it('auditoría: filtra por alcance, actor, negocio y fechas, con cursor', async () => {
    const mine = await admin.get(
      `/api/v1/platform/audit?scope=platform&actor=${encodeURIComponent(adminEmail)}&limit=2`,
    );
    expect(mine.status).toBe(200);
    const page = platformPageSchema(platformAuditRowSchema).parse(mine.body);
    expect(page.data).toHaveLength(2);
    expect(page.data.every((r) => r.scope === 'platform' && r.actorEmail === adminEmail)).toBe(
      true,
    );
    // La consulta misma ya quedó en la auditoría (se registra antes de leer).
    expect(page.data.map((r) => r.data?.section)).toEqual(['audit', 'security']);
    const next = await admin.get(
      `/api/v1/platform/audit?scope=platform&actor=${encodeURIComponent(adminEmail)}&limit=2&cursor=${encodeURIComponent(page.nextCursor ?? '')}`,
    );
    const page2 = platformPageSchema(platformAuditRowSchema).parse(next.body);
    expect(page2.data.map((r) => r.id)).not.toContain(page.data[0]?.id);

    // Por negocio: solo su auditoría, sin los datos.
    const byBusiness = await admin.get(`/api/v1/platform/audit?businessId=${businessId}`);
    const rows = platformPageSchema(platformAuditRowSchema).parse(byBusiness.body).data;
    expect(rows.every((r) => r.businessId === businessId && r.data === null)).toBe(true);

    const future = await admin.get('/api/v1/platform/audit?from=2999-01-01');
    expect(platformPageSchema(platformAuditRowSchema).parse(future.body).data).toEqual([]);
    expect((await admin.get('/api/v1/platform/audit?from=ayer')).status).toBe(422);
    expect((await admin.get('/api/v1/platform/audit?scope=otro')).status).toBe(422);
  });

  it('operación: pulso del cron, cola, base y backups', async () => {
    // Antes de la primera corrida del cron también responde (si este archivo corre primero).
    const before = await admin.get('/api/v1/platform/operation');
    expect(before.status).toBe(200);
    const cron = await request(app).post('/api/v1/internal/cron').set('X-Cron-Secret', cronSecret);
    expect(cron.body).toHaveProperty('oldPlatformEvents');
    const res = await admin.get('/api/v1/platform/operation');
    expect(res.status).toBe(200);
    const operation = platformOperationSchema.parse(res.body);
    expect(operation.cron.lastAt).not.toBeNull();
    expect(operation.cron.runs24h).toBeGreaterThanOrEqual(1);
    expect(operation.database.sizeBytes).toBeGreaterThan(0);
    expect(operation.database.limitBytes).toBe(512 * 1024 * 1024);
    expect(operation.backups).toBe('paused');
  });

  it('privacidad: las exportaciones de datos quedan registradas', async () => {
    expect((await victim.agent.get('/api/v1/me/export')).status).toBe(200);
    const res = await admin.get('/api/v1/platform/privacy');
    const privacy = platformPrivacySchema.parse(res.body);
    expect(privacy.exports30).toBeGreaterThanOrEqual(1);
    expect(privacy.recent).toContainEqual(
      expect.objectContaining({ kind: 'privacy.export', email: victim.email }),
    );
  });

  it('para cualquier otra cuenta, estas secciones no existen', async () => {
    for (const path of ['security', 'audit', 'operation', 'privacy']) {
      expectHidden(await victim.agent.get(`/api/v1/platform/${path}`));
      expectHidden(await request(app).get(`/api/v1/platform/${path}`));
    }
  });
});

describe('permisos en la base', () => {
  it('turnok_api solo agrega a la auditoría de la plataforma y no puede crear funciones ahí', async () => {
    await expect(sql`update platform_audit_log set action = 'x'`.execute(db)).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql`delete from platform_audit_log`.execute(db)).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql`update platform_events set kind = 'x'`.execute(db)).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql`delete from platform_events`.execute(db)).rejects.toThrow(/permission denied/);
    await expect(
      sql`create function platform.otra() returns int language sql as 'select 1'`.execute(db),
    ).rejects.toThrow(/permission denied/);
  });
});
