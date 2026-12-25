import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 8 });
const mails = createMemoryMailSender();
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({ db, queue, mails });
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

function reserve(client: Guest, business: Business, startsAt: string, key: string = randomUUID()) {
  return request(app)
    .post('/api/v1/public/bookings')
    .set('Idempotency-Key', key)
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
    get: (path = '') =>
      request(app).get(`/api/v1/public/booking${path}`).set('X-Booking-Token', token),
    post: (path: string) =>
      request(app).post(`/api/v1/public/booking${path}`).set('X-Booking-Token', token),
  };
}

describe('reservar en la página pública', () => {
  it('un cliente reserva y el turno aparece en la agenda del negocio', async () => {
    const business = await bookableBusiness();
    const { day, slots } = await freeSlots(business);
    // De 09:00 a 18:00 cada 30 min, con turnos de 30: 18 horarios, con la zona del negocio.
    expect(slots).toHaveLength(18);
    expect(slots[0]?.startsAt).toBe(`${day}T09:00:00-03:00`);

    const client = guest();
    const res = await reserve(client, business, `${day}T10:00:00-03:00`).expect(201);
    expect(res.body.booking).toMatchObject({
      status: 'CONFIRMED',
      source: 'ONLINE',
      serviceName: 'Corte',
      resourceName: 'Ana',
      startsAt: `${day}T10:00:00-03:00`,
    });
    expect(res.body.payment).toBeNull();

    const agenda = await business.owner.agent
      .get(`${business.base}/bookings`)
      .query({ date: day })
      .expect(200);
    expect(agenda.body.data).toHaveLength(1);
    expect(agenda.body.data[0]).toMatchObject({
      id: res.body.booking.id,
      customer: { email: client.email },
    });

    // El turno bloquea de 10:00 a 10:40 (con la preparación): se van 09:30 (llega a 10:10),
    // 10:00 y 10:30; 09:00 y 11:00 siguen libres.
    const after = await freeSlots(business);
    const times = after.slots.map((s) => s.startsAt.slice(11, 16));
    for (const taken of ['09:30', '10:00', '10:30']) expect(times).not.toContain(taken);
    expect(times).toEqual(expect.arrayContaining(['09:00', '11:00']));

    // Con `since`, la agenda trae solo lo que cambió.
    const since = agenda.body.serverTime as string;
    const nothing = await business.owner.agent
      .get(`${business.base}/bookings`)
      .query({ date: day, since: new Date(Date.parse(since) + 120_000).toISOString() })
      .expect(200);
    expect(nothing.body.data).toHaveLength(0);

    // El mail de confirmación trae el enlace para ver, cancelar o agregar al calendario.
    const token = await linkSentTo(client.email, '/turnos/ver');
    // El token va en una cabecera, nunca en la URL de la API (que queda en los logs).
    const viaMail = await request(app)
      .get('/api/v1/public/booking')
      .set('X-Booking-Token', token)
      .expect(200);
    expect(viaMail.body.id).toBe(res.body.booking.id);
    await request(app).get(`/api/v1/public/bookings/${token}`).expect(404);
    await request(app).get('/api/v1/public/booking').expect(404);
    const ics = await request(app)
      .get('/api/v1/public/booking/calendar.ics')
      .set('X-Booking-Token', token)
      .expect(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.text).toContain('SUMMARY:Corte en Peluquería Centro');

    // Un cursor que no armó la API es un error de validación, no un 500.
    const badCustomers = await business.owner.agent
      .get(`${business.base}/customers`)
      .query({ cursor: 'no es base64url!' });
    expect(badCustomers.status).toBe(422);

    // Sin los datos del cliente no hay reserva.
    const anonymous = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', randomUUID())
      .send({
        businessSlug: business.slug,
        serviceId: business.serviceId,
        resourceId: business.resourceId,
        startsAt: `${day}T11:00:00-03:00`,
      });
    expect(anonymous.status).toBe(422);
  });

  it('dos reservas simultáneas del mismo horario dejan solo una', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const [first, second] = [guest(), guest()];
    const startsAt = `${day}T11:00:00-03:00`;

    const results = await Promise.all([
      reserve(first, business, startsAt),
      reserve(second, business, startsAt),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const rejected = results.find((r) => r.status === 409);
    expect(rejected?.body.error.code).toBe('SLOT_TAKEN');
    expect(rejected?.body.error.details.alternatives.length).toBeGreaterThan(0);

    const agenda = await business.owner.agent
      .get(`${business.base}/bookings`)
      .query({ date: day })
      .expect(200);
    expect(agenda.body.data).toHaveLength(1);
  });

  it('reintentar con la misma clave devuelve el mismo turno', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const client = guest();
    const key = randomUUID();
    const first = await reserve(client, business, `${day}T12:00:00-03:00`, key).expect(201);
    const again = await reserve(client, business, `${day}T12:00:00-03:00`, key).expect(200);
    expect(again.body.booking.id).toBe(first.body.booking.id);
    const other = await reserve(client, business, `${day}T13:00:00-03:00`, key);
    expect(other.status).toBe(422);
    expect(other.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const someoneElse = await reserve(guest(), business, `${day}T12:00:00-03:00`, key);
    expect(someoneElse.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });

  it('frena muchas reservas desde la misma IP', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const ip = guest().ip;
    const statuses: number[] = [];
    for (const hour of [9, 10, 11, 12, 13, 14]) {
      const res = await reserve(
        { ...guest(), ip },
        business,
        `${day}T${String(hour).padStart(2, '0')}:00:00-03:00`,
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(statuses[5]).toBe(429);
  });

  it('rechaza horarios fuera del horario y clientes bloqueados', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const client = guest();
    const closed = await reserve(client, business, `${day}T20:00:00-03:00`);
    expect(closed.status).toBe(422);
    const misaligned = await reserve(client, business, `${day}T10:10:00-03:00`);
    expect(misaligned.status).toBe(422);

    const booked = await reserve(client, business, `${day}T15:00:00-03:00`).expect(201);
    const customerId = (
      await business.owner.agent.get(`${business.base}/bookings/${booked.body.booking.id}`)
    ).body.customer.id as string;
    await business.owner.agent.get(`${business.base}/customers/${customerId}`).expect(200);
    const log = await business.owner.agent.get(`${business.base}/audit-log`).expect(200);
    expect(log.body.data[0]).toMatchObject({ action: 'customer.viewed', entityId: customerId });
    await business.owner.agent.post(`${business.base}/customers/${customerId}/block`).expect(204);
    const blocked = await reserve(client, business, `${day}T16:00:00-03:00`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('CUSTOMER_BLOCKED');
  });
});

describe('después de reservar', () => {
  it('el cliente cancela desde el enlace del mail; el negocio no puede archivar el recurso con turnos', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const client = guest();
    const res = await reserve(client, business, `${day}T09:00:00-03:00`).expect(201);
    const id = res.body.booking.id as string;

    const archive = await business.owner.agent.post(
      `${business.base}/resources/${business.resourceId}/archive`,
    );
    expect(archive.status).toBe(409);
    expect(archive.body.error.code).toBe('HAS_FUTURE_BOOKINGS');

    const link = viaLink(await linkSentTo(client.email, '/turnos/ver'));
    const cancelled = await link.post('/cancel').expect(200);
    expect(cancelled.body).toMatchObject({ id, status: 'CANCELLED', cancelledBy: 'CUSTOMER' });
    const twice = await link.post('/cancel');
    expect(twice.status).toBe(409);
    await linkSentTo(client.email, '/turnos/ver');
    expect(mails.sent.findLast((m) => m.to === client.email)?.subject).toContain('cancelado');
  });

  it('el negocio carga un turno para un cliente sin cuenta', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const res = await business.owner.agent
      .post(`${business.base}/bookings`)
      .send({
        serviceId: business.serviceId,
        resourceId: business.resourceId,
        startsAt: `${day}T17:00:00-03:00`,
        customer: { name: 'Juan Sin Cuenta', phone: '351 555 0000' },
      })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'CONFIRMED', source: 'STAFF' });
    const customers = await business.owner.agent
      .get(`${business.base}/customers`)
      .query({ query: 'juan' })
      .expect(200);
    expect(customers.body.data).toMatchObject([{ name: 'Juan Sin Cuenta', hasAccount: false }]);
  });

  it('el panel ve libre el lugar del turno que está moviendo; la página pública, no', async () => {
    const business = await bookableBusiness();
    const { day } = await freeSlots(business);
    const startsAt = `${day}T09:00:00-03:00`;
    const res = await reserve(guest(), business, startsAt).expect(201);
    const starts = async (extra: string) => {
      const list = await business.owner.agent
        .get(
          `${business.base}/availability?serviceId=${business.serviceId}&from=${day}&to=${day}${extra}`,
        )
        .expect(200);
      return (list.body.slots as { startsAt: string }[]).map((s) => Date.parse(s.startsAt));
    };
    expect(await starts('')).not.toContain(Date.parse(startsAt));
    expect(await starts(`&exceptBookingId=${res.body.booking.id as string}`)).toContain(
      Date.parse(startsAt),
    );
  });

  it('un negocio no ve los turnos ni los clientes de otro', async () => {
    const [mine, other] = await Promise.all([bookableBusiness(), bookableBusiness()]);
    const { day } = await freeSlots(mine);
    const client = guest();
    const res = await reserve(client, mine, `${day}T09:30:00-03:00`).expect(201);
    const id = res.body.booking.id as string;

    await other.owner.agent.get(`${other.base}/bookings/${id}`).expect(404);
    await other.owner.agent.post(`${other.base}/bookings/${id}/cancel`).expect(404);
    const agenda = await other.owner.agent
      .get(`${other.base}/bookings`)
      .query({ date: day })
      .expect(200);
    expect(agenda.body.data).toHaveLength(0);
    // Sin el token del enlace no se ve el turno.
    await viaLink('token-inventado').get().expect(404);

    // Cancelar desde el negocio queda auditado; bloquear a un cliente, también.
    const own = mine.owner.agent;
    await own.post(`${mine.base}/bookings/${id}/cancel`).send({ reason: 'Feriado' }).expect(200);
    const customers = await own.get(`${mine.base}/customers`).expect(200);
    const customerId = customers.body.data[0].id as string;
    await own.post(`${mine.base}/customers/${customerId}/block`).expect(204);
    const log = await own.get(`${mine.base}/audit-log`).expect(200);
    expect(log.body.data).toMatchObject([
      { action: 'customer.blocked', entityId: customerId },
      { action: 'booking.cancelled', entityId: id, data: { reason: 'Feriado' } },
    ]);
  });
});

describe('datos personales', () => {
  it('el único administrador de un negocio no puede irse sin dejar otro', async () => {
    const business = await bookableBusiness();
    const owner = await business.owner.agent.delete('/api/v1/me').send({ password });
    expect(owner.body.error.code).toBe('LAST_ADMIN');
  });
});
