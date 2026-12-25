import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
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
/** Reloj de la API: se adelanta para llegar a la hora de cada tarea. */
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
  offsetMs = 0;
  await queue.stop();
  await db.destroy();
});

const password = 'una clave bien larga';
const HOUR = 3_600_000;

async function person() {
  const email = `persona-${randomUUID()}@example.com`;
  const agent = request.agent(app);
  await agent.post('/api/v1/auth/register').send({ name: 'Cliente', email, password }).expect(202);
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes('/verificar-mail'));
  const token = mail && /token=([\w-]+)/.exec(mail.text)?.[1];
  if (!token) throw new Error(`No llegó el mail de verificación a ${email}`);
  await agent.post('/api/v1/auth/verify-email').send({ token }).expect(200);
  return { agent, email };
}

const statusOf = async (id: string) =>
  (await db.selectFrom('bookings').select('status').where('id', '=', id).executeTakeFirstOrThrow())
    .status;

/** Negocio sin cobro con un turno confirmado pasado mañana a las 10 (hora del negocio). */
async function confirmedBooking() {
  const owner = await person();
  const slug = `negocio-${randomUUID().slice(0, 8)}`;
  const created = await owner.agent
    .post('/api/v1/businesses')
    .send({ name: 'Taller Norte', slug, timezone: 'America/Argentina/Cordoba' })
    .expect(201);
  const businessId = created.body.business.id as string;
  const base = `/api/v1/businesses/${businessId}`;
  const service = await owner.agent
    .post(`${base}/services`)
    .send({ name: 'Service', durationMinutes: 60, priceCents: 0 })
    .expect(201);
  const resource = await owner.agent.post(`${base}/resources`).send({ name: 'Box 1' }).expect(201);
  const resourceId = resource.body.id as string;
  await owner.agent
    .put(`${base}/resources/${resourceId}/services`)
    .send({ serviceIds: [service.body.id] })
    .expect(200);
  await owner.agent
    .put(`${base}/resources/${resourceId}/availability`)
    .send({
      rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    })
    .expect(200);

  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const startsAt = `${day}T10:00:00-03:00`;
  // El cliente reserva sin cuenta.
  const client = {
    name: 'Cliente',
    email: `cliente-${randomUUID()}@example.com`,
    phone: '351 555 0000',
  };
  const res = await request(app)
    .post('/api/v1/public/bookings')
    .set('Idempotency-Key', randomUUID())
    .send({
      businessSlug: slug,
      serviceId: service.body.id,
      resourceId,
      startsAt,
      customer: client,
    })
    .expect(201);
  expect(res.body.booking.status).toBe('CONFIRMED');
  return {
    businessId,
    client,
    bookingId: res.body.booking.id as string,
    startsAtMs: Date.parse(startsAt),
  };
}

const cron = () =>
  request(app).post('/api/v1/internal/cron').set('X-Cron-Secret', cronSecret).expect(200);

/** Adelanta el reloj de la API hasta `at`. */
const travelTo = (at: number) => {
  offsetMs = at - Date.now();
};

describe('tareas programadas', () => {
  it('el recordatorio de 24 horas sale una sola vez aunque la tarea corra dos veces', async () => {
    const booking = await confirmedBooking();
    const reminders = () =>
      mails.sent.filter(
        (m) => m.to === booking.client.email && m.subject.startsWith('Recordatorio'),
      );

    // A 25 horas todavía no corresponde.
    travelTo(booking.startsAtMs - 25 * HOUR);
    await cron();
    expect(reminders()).toHaveLength(0);

    // A 23 horas: dos corridas a la vez y una tercera después.
    travelTo(booking.startsAtMs - 23 * HOUR);
    await Promise.all([cron(), cron()]);
    await cron();
    await queue.drain();
    expect(reminders()).toHaveLength(1);
    expect(reminders()[0]?.text).toContain('Taller Norte');
    expect(reminders()[0]?.text).toContain('/turnos/ver?token=');

    const sent = await db
      .selectFrom('notifications_sent')
      .select('kind')
      .where('booking_id', '=', booking.bookingId)
      .execute();
    expect(sent).toEqual([{ kind: 'reminder_24h' }]);
    offsetMs = 0;
  });

  it('un turno que ya tuvo recordatorio y pasa a otra semana recibe otro para la fecha nueva', async () => {
    const booking = await confirmedBooking();
    const reminders = () =>
      mails.sent.filter(
        (m) => m.to === booking.client.email && m.subject.startsWith('Recordatorio'),
      );
    travelTo(booking.startsAtMs - 23 * HOUR);
    await cron();
    await queue.drain();
    expect(reminders()).toHaveLength(1);

    await db
      .updateTable('bookings')
      .set({
        starts_at: sql<Date>`starts_at + interval '7 days'`,
        ends_at: sql<Date>`ends_at + interval '7 days'`,
        blocked_range: sql<string>`tstzrange(lower(blocked_range) + interval '7 days', upper(blocked_range) + interval '7 days', '[)')`,
      })
      .where('id', '=', booking.bookingId)
      .execute();
    await cron();
    await queue.drain();
    expect(reminders()).toHaveLength(1);

    travelTo(booking.startsAtMs + 7 * 24 * HOUR - 23 * HOUR);
    await cron();
    await cron();
    await queue.drain();
    expect(reminders()).toHaveLength(2);
    offsetMs = 0;
  });

  it('un turno cancelado no recibe recordatorio', async () => {
    const booking = await confirmedBooking();
    await queue.drain();
    const mail = mails.sent.findLast(
      (m) => m.to === booking.client.email && m.text.includes('/turnos/ver'),
    );
    const token = mail && /token=([\w-]+)/.exec(mail.text)?.[1];
    await request(app)
      .post('/api/v1/public/booking/cancel')
      .set('X-Booking-Token', token ?? '')
      .send({})
      .expect(200);
    travelTo(booking.startsAtMs - 23 * HOUR);
    await cron();
    await queue.drain();
    expect(
      mails.sent.filter(
        (m) => m.to === booking.client.email && m.subject.startsWith('Recordatorio'),
      ),
    ).toHaveLength(0);
    offsetMs = 0;
  });

  it('el turno confirmado pasa a atendido cuando termina y los eventos de producto quedan', async () => {
    const booking = await confirmedBooking();
    travelTo(booking.startsAtMs + 30 * 60_000);
    await cron();
    expect(await statusOf(booking.bookingId)).toBe('confirmed');

    travelTo(booking.startsAtMs + 61 * 60_000);
    await cron();
    expect(await statusOf(booking.bookingId)).toBe('completed');
    offsetMs = 0;

    const events = await db
      .selectFrom('product_events')
      .select('name')
      .where('business_id', '=', booking.businessId)
      .orderBy('id')
      .execute();
    expect(events.map((e) => e.name)).toEqual([
      'business_created',
      'service_created',
      'availability_set',
      'booking_created',
    ]);
  });

  it('borra las subidas abandonadas y los comprobantes de turnos de hace más de 180 días', async () => {
    const booking = await confirmedBooking();
    const fileRow = (key: string, status: 'pending' | 'ready') =>
      db
        .insertInto('files')
        .values({
          business_id: booking.businessId,
          kind: 'receipt',
          storage_key: key,
          content_type: 'image/webp',
          size_bytes: 10,
          status,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

    // Una subida que nunca se confirmó (la tarea usa el reloj adelantado: más de un día).
    const orphanKey = `uploads/${randomUUID()}`;
    await storage.put('private', orphanKey, Buffer.from('x'), 'image/png');
    const orphan = await fileRow(orphanKey, 'pending');

    // Un comprobante aprobado del turno.
    const receiptKey = `receipts/${booking.businessId}/${randomUUID()}.webp`;
    await storage.put('private', receiptKey, Buffer.from('y'), 'image/webp');
    const receiptFile = await fileRow(receiptKey, 'ready');
    await db
      .insertInto('payment_receipts')
      .values({
        business_id: booking.businessId,
        booking_id: booking.bookingId,
        file_id: receiptFile.id,
        status: 'approved',
      })
      .execute();

    // A los 179 días el comprobante sigue; la subida abandonada ya no.
    travelTo(booking.startsAtMs + 179 * 86_400_000);
    await cron();
    expect(await storage.get('private', orphanKey)).toBeNull();
    expect(
      await db.selectFrom('files').select('id').where('id', '=', orphan.id).executeTakeFirst(),
    ).toBeUndefined();
    expect(await storage.get('private', receiptKey)).not.toBeNull();

    travelTo(booking.startsAtMs + 181 * 86_400_000);
    await cron();
    offsetMs = 0;
    expect(await storage.get('private', receiptKey)).toBeNull();
    const left = await db
      .selectFrom('payment_receipts')
      .select('id')
      .where('booking_id', '=', booking.bookingId)
      .execute();
    expect(left).toEqual([]);
    expect(
      await db.selectFrom('files').select('id').where('id', '=', receiptFile.id).executeTakeFirst(),
    ).toBeUndefined();
  });
});
