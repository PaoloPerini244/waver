import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { createMemoryStorage } from '../../src/modules/files/storage.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, cronSecret, logger } from './harness.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 8 });
const mails = createMemoryMailSender();
const storage = createMemoryStorage();
/** Reloj de la API: se adelanta para probar los vencimientos. */
let offsetMs = 0;
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({
    db,
    queue,
    mails,
    storage,
    now: () => new Date(Date.now() + offsetMs),
  });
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

async function linkSentTo(email: string, path: string) {
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes(path));
  if (!mail) throw new Error(`No llegó el mail con ${path} a ${email}`);
  const token = /token=([\w-]+)/.exec(mail.text)?.[1];
  if (!token) throw new Error('El mail no trae el token');
  return token;
}

async function person() {
  const email = newEmail();
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/register').send({ name: 'Cliente', email, password }).expect(202);
  const token = await linkSentTo(email, '/verificar-mail');
  await agent.post('/api/v1/auth/verify-email').send({ token }).expect(200);
  return { agent, email };
}

/** Negocio con un servicio de 30 min (+10 de preparación) y un recurso que atiende todos los días. */
async function bookableBusiness() {
  const owner = await person();
  const slug = `negocio-${randomUUID().slice(0, 8)}`;
  const created = await owner.agent
    .post('/api/v1/businesses')
    .send({ name: 'Peluquería Centro', slug, timezone: 'America/Argentina/Cordoba' })
    .expect(201);
  const base = `/api/v1/businesses/${created.body.business.id as string}`;
  await owner.agent
    .patch(`${base}/settings`)
    .send({ minNoticeMinutes: 0, slotIntervalMinutes: 30, maxActiveBookingsPerCustomer: 5 })
    .expect(200);
  const service = await owner.agent
    .post(`${base}/services`)
    .send({ name: 'Corte', durationMinutes: 30, bufferAfterMinutes: 10, priceCents: 800000 })
    .expect(201);
  const resource = await owner.agent.post(`${base}/resources`).send({ name: 'Ana' }).expect(201);
  await owner.agent
    .put(`${base}/resources/${resource.body.id as string}/services`)
    .send({ serviceIds: [service.body.id] })
    .expect(200);
  await owner.agent
    .put(`${base}/resources/${resource.body.id as string}/availability`)
    .send({
      rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    })
    .expect(200);
  return {
    owner,
    slug,
    base,
    serviceId: service.body.id as string,
    resourceId: resource.body.id as string,
  };
}

type Business = Awaited<ReturnType<typeof bookableBusiness>>;

/** Horarios libres de pasado mañana (lejos de la antelación y del cambio de día). */
async function freeSlots(business: Business) {
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const res = await request(app)
    .get(`/api/v1/public/businesses/${business.slug}/availability`)
    .query({ serviceId: business.serviceId, from: day, to: day })
    .expect(200);
  expect(res.headers['cache-control']).toContain('no-store');
  return { day, slots: res.body.slots as { startsAt: string; resourceIds: string[] }[] };
}

/** Cliente sin cuenta, con su propia IP (el límite de reservas va por IP y por mail). */
function guest() {
  const n = () => Math.floor(Math.random() * 250) + 1;
  return {
    name: 'Cliente',
    email: newEmail(),
    phone: '+54 351 555-0000',
    ip: `10.${n()}.${n()}.${n()}`,
  };
}
type Guest = ReturnType<typeof guest>;

function reserve(client: Guest, business: Business, startsAt: string) {
  return request(app)
    .post('/api/v1/public/bookings')
    .set('Idempotency-Key', randomUUID())
    .set('X-Forwarded-For', client.ip)
    .send({
      businessSlug: business.slug,
      serviceId: business.serviceId,
      resourceId: business.resourceId,
      startsAt,
      customer: { name: client.name, email: client.email, phone: client.phone },
    });
}

/** Lo que hace el cliente desde el enlace del mail (el token va en una cabecera). */
function viaLink(token: string) {
  return {
    get: (path: string) => request(app).get(path).set('X-Booking-Token', token),
    post: (path: string) => request(app).post(path).set('X-Booking-Token', token),
  };
}
type Link = ReturnType<typeof viaLink>;

/** El enlace del último mail que le llegó al cliente (cada mail trae un token nuevo). */
const link = async (client: Guest) => viaLink(await linkSentTo(client.email, '/turnos/ver'));

/** Negocio que cobra el total por transferencia, con 30 minutos para subir el comprobante. */
async function chargingBusiness() {
  const business = await bookableBusiness();
  await business.owner.agent
    .patch(`${business.base}/settings`)
    .send({
      paymentMode: 'FULL',
      paymentWindowMinutes: 30,
      transferAlias: 'peluqueria.centro',
      transferHolder: 'Ana Pérez',
    })
    .expect(200);
  return business;
}

async function pendingBooking(business: Business, hour: string) {
  const { day } = await freeSlots(business);
  const client = guest();
  const res = await reserve(client, business, `${day}T${hour}:00-03:00`).expect(201);
  expect(res.body.booking.status).toBe('PENDING_PAYMENT');
  expect(res.body.payment).toMatchObject({ alias: 'peluqueria.centro' });
  return { client, bookingId: res.body.booking.id as string, startsAt: `${day}T${hour}:00-03:00` };
}

/** Pide la URL, «sube» los bytes al almacenamiento en memoria y confirma. */
async function sendReceipt(agent: Link, bytes: Buffer, contentType = 'image/png') {
  const upload = await agent
    .post('/api/v1/public/booking/receipt/upload-url')
    .send({ contentType, sizeBytes: bytes.length });
  if (upload.status !== 201) return upload;
  const key = new URL(upload.body.uploadUrl as string).pathname.replace('/upload/', '');
  storage.objects.set(key, bytes);
  return agent.post('/api/v1/public/booking/receipt').send({ fileId: upload.body.fileId });
}

const png = () =>
  sharp({ create: { width: 40, height: 40, channels: 3, background: '#88aaee' } })
    .png()
    .toBuffer();

const cron = () =>
  request(app).post('/api/v1/internal/cron').set('X-Cron-Secret', cronSecret).expect(200);

describe('cobro con comprobante', () => {
  it('reservar → subir el comprobante → aprobar confirma el turno y queda auditado', async () => {
    const business = await chargingBusiness();
    const { client, bookingId } = await pendingBooking(business, '10:00');

    expect((await sendReceipt(await link(client), await png())).status).toBe(204);
    const mine = await (await link(client)).get(`/api/v1/public/booking`).expect(200);
    expect(mine.body.receipt).toEqual({ status: 'PENDING_REVIEW', rejectReason: null });
    const again = await (
      await link(client)
    )
      .post(`/api/v1/public/booking/receipt/upload-url`)
      .send({ contentType: 'image/png', sizeBytes: 100 })
      .expect(409);
    expect(again.body.error.code).toBe('RECEIPT_ALREADY_SENT');

    const list = await business.owner.agent.get(`${business.base}/receipts`).expect(200);
    expect(list.body.data).toHaveLength(1);
    const receipt = list.body.data[0];
    expect(receipt).toMatchObject({
      status: 'PENDING_REVIEW',
      contentType: 'image/webp',
      booking: { id: bookingId, serviceName: 'Corte', customerName: 'Cliente' },
    });
    const file = await business.owner.agent
      .get(`${business.base}/receipts/${receipt.id as string}/file-url`)
      .expect(200);
    expect(file.body.url).toContain('disposition=inline');

    // El cliente ve su propio comprobante; otro cliente, no.
    const own = await (
      await link(client)
    )
      .get(`/api/v1/public/booking/receipt/file-url`)
      .expect(200);
    expect(own.body.url).toContain('disposition=inline');
    const stranger = viaLink('token-inventado');
    await stranger.get(`/api/v1/public/booking/receipt/file-url`).expect(404);

    // Otro cliente no puede subir al turno ajeno.
    await stranger
      .post(`/api/v1/public/booking/receipt/upload-url`)
      .send({ contentType: 'image/png', sizeBytes: 100 })
      .expect(404);

    await business.owner.agent
      .post(`${business.base}/receipts/${receipt.id as string}/approve`)
      .expect(204);
    const confirmed = await (await link(client)).get(`/api/v1/public/booking`).expect(200);
    expect(confirmed.body).toMatchObject({
      status: 'CONFIRMED',
      receipt: { status: 'APPROVED' },
    });
    await business.owner.agent
      .post(`${business.base}/receipts/${receipt.id as string}/approve`)
      .expect(409);
    await queue.drain();
    expect(
      mails.sent.some((m) => m.to === client.email && m.subject.startsWith('Turno confirmado')),
    ).toBe(true);

    const audit = await business.owner.agent.get(`${business.base}/audit-log`).expect(200);
    expect(audit.body.data[0]).toMatchObject({
      action: 'receipt.approved',
      entityId: receipt.id,
      data: { bookingId },
    });
    // Ver el comprobante también quedó auditado (el cliente viendo el suyo, no).
    const views = audit.body.data.filter((e: { action: string }) => e.action === 'receipt.viewed');
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ entityId: receipt.id });
  });

  it('rechaza archivos que no son imagen ni PDF, y el negocio puede rechazar el comprobante', async () => {
    const business = await chargingBusiness();
    const { client, startsAt } = await pendingBooking(business, '11:00');

    const fake = await sendReceipt(await link(client), Buffer.from('no soy una imagen'));
    expect(fake.status).toBe(422);
    const tooBig = await (
      await link(client)
    )
      .post(`/api/v1/public/booking/receipt/upload-url`)
      .send({ contentType: 'image/png', sizeBytes: 6 * 1024 * 1024 });
    expect(tooBig.status).toBe(422);

    const pdf = Buffer.from('%PDF-1.4\n%comprobante\n');
    expect((await sendReceipt(await link(client), pdf, 'application/pdf')).status).toBe(204);
    const list = await business.owner.agent.get(`${business.base}/receipts`).expect(200);
    const receipt = list.body.data[0];
    expect(receipt.contentType).toBe('application/pdf');
    const file = await business.owner.agent
      .get(`${business.base}/receipts/${receipt.id as string}/file-url`)
      .expect(200);
    expect(file.body.url).toContain('disposition=attachment');

    await business.owner.agent
      .post(`${business.base}/receipts/${receipt.id as string}/reject`)
      .send({ reason: 'El monto no coincide' })
      .expect(204);
    const mine = await (await link(client)).get(`/api/v1/public/booking`).expect(200);
    expect(mine.body).toMatchObject({
      status: 'CANCELLED',
      cancelledBy: 'BUSINESS',
      receipt: { status: 'REJECTED', rejectReason: 'El monto no coincide' },
    });
    // El horario quedó libre otra vez.
    const other = guest();
    await reserve(other, business, startsAt).expect(201);
    await queue.drain();
    expect(
      mails.sent.some((m) => m.to === client.email && m.text.includes('El monto no coincide')),
    ).toBe(true);
  });

  it('si el cliente cancela con el comprobante en revisión, se puede rechazar pero no aprobar', async () => {
    const business = await chargingBusiness();
    const { client } = await pendingBooking(business, '12:00');
    const pdf = Buffer.from('%PDF-1.4\n%comprobante\n');
    expect((await sendReceipt(await link(client), pdf, 'application/pdf')).status).toBe(204);
    await (await link(client)).post('/api/v1/public/booking/cancel').send({}).expect(200);
    const list = await business.owner.agent.get(`${business.base}/receipts`).expect(200);
    const receipt = `${business.base}/receipts/${list.body.data[0].id as string}`;
    await business.owner.agent.post(`${receipt}/approve`).expect(409);
    await business.owner.agent.post(`${receipt}/reject`).send({ reason: 'Canceló' }).expect(204);
    const mine = await (await link(client)).get('/api/v1/public/booking').expect(200);
    expect(mine.body).toMatchObject({ status: 'CANCELLED', cancelledBy: 'CUSTOMER' });
  });

  it('un turno sin comprobante vence solo; uno con comprobante en revisión espera', async () => {
    const business = await chargingBusiness();
    const late = await pendingBooking(business, '12:00');
    const waiting = await pendingBooking(business, '13:00');
    expect((await sendReceipt(await link(waiting.client), await png())).status).toBe(204);

    // Sin el secreto no corre nada.
    await request(app).post('/api/v1/internal/cron').expect(401);
    await cron();
    expect((await (await link(late.client)).get(`/api/v1/public/booking`)).body.status).toBe(
      'PENDING_PAYMENT',
    );

    offsetMs = 31 * 60_000;
    try {
      const upload = await (
        await link(late.client)
      )
        .post(`/api/v1/public/booking/receipt/upload-url`)
        .send({ contentType: 'image/png', sizeBytes: 100 })
        .expect(409);
      expect(upload.body.error.code).toBe('PAYMENT_EXPIRED');
      const res = await cron();
      expect(res.body.expiredBookings).toBeGreaterThanOrEqual(1);
    } finally {
      offsetMs = 0;
    }
    const expired = await (await link(late.client)).get(`/api/v1/public/booking`).expect(200);
    expect(expired.body.status).toBe('EXPIRED');
    const kept = await (await link(waiting.client)).get(`/api/v1/public/booking`).expect(200);
    expect(kept.body.status).toBe('PENDING_PAYMENT');
    expect(
      mails.sent.some((m) => m.to === late.client.email && m.subject.startsWith('Se venció')),
    ).toBe(true);
    // El horario vencido se liberó.
    const other = guest();
    await reserve(other, business, late.startsAt).expect(201);
  });

  it('un turno sin pago vencido libera el horario sin esperar al cron', async () => {
    const business = await chargingBusiness();
    const late = await pendingBooking(business, '15:00');
    const at = Date.parse(late.startsAt);
    const offered = async () =>
      (await freeSlots(business)).slots.some((slot) => Date.parse(slot.startsAt) === at);
    expect(await offered()).toBe(false);

    offsetMs = 31 * 60_000;
    try {
      // El cron corre una vez por hora (D59): mostrar horarios y reservar vencen lo que ya pasó.
      expect(await offered()).toBe(true);
      await reserve(guest(), business, late.startsAt).expect(201);
    } finally {
      offsetMs = 0;
    }
    const expired = await (await link(late.client)).get(`/api/v1/public/booking`).expect(200);
    expect(expired.body.status).toBe('EXPIRED');
  });

  it('un negocio no ve los comprobantes de otro', async () => {
    const business = await chargingBusiness();
    const { client } = await pendingBooking(business, '14:00');
    expect((await sendReceipt(await link(client), await png())).status).toBe(204);
    const list = await business.owner.agent.get(`${business.base}/receipts`).expect(200);
    const receiptId = list.body.data[0].id as string;

    const other = await chargingBusiness();
    const theirs = await other.owner.agent.get(`${other.base}/receipts`).expect(200);
    expect(theirs.body.data).toHaveLength(0);
    await other.owner.agent.get(`${other.base}/receipts/${receiptId}/file-url`).expect(404);
    await other.owner.agent.post(`${other.base}/receipts/${receiptId}/approve`).expect(404);
  });
});
