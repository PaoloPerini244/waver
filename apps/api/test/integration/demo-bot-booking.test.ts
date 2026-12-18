import { randomInt, randomUUID } from 'node:crypto';
import { DEMO_CODE_HEADER } from '@waver/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { createDemoBotData } from '../../src/modules/bot/demo-data.ts';
import type { LlmClient, LlmResponse, LlmToolResultBlock } from '../../src/modules/bot/llm.ts';
import { createDemoChat } from '../../src/modules/demo/chat.ts';
import { generateDemoCode, hashDemoCode } from '../../src/modules/demo/invites.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

// Reserva por el bot contra la base real (Postgres del CI): el botón crea el turno con
// `bookings.create`, igual que la página pública (mismo doble turno, mismo mail, idempotente).

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 8 });
const mails = createMemoryMailSender();
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];
const run = randomUUID().slice(0, 8);
const slug = `bot-${run}`;
// La disponibilidad da la hora con el desvío del negocio; el panel, en UTC.
const iso = (at: string) => new Date(at).toISOString();
// El reintento ve los turnos del intento anterior en el mismo negocio: se cuentan los del mail.
const ofEmail = (rows: { customer: { email: string } }[], email: string) =>
  rows.filter((r) => r.customer.email === email);
const TZ = 'America/Argentina/Cordoba';
const password = 'una clave bien larga';
const sessions: string[] = [];

/** El turno que el LLM con guion propone (lo fija el test antes de chatear). */
const target = { dia: '', hora: '' };
const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 };
const reply = (content: LlmResponse['content'], stop: LlmResponse['stop_reason']) => ({
  model: 'x',
  content,
  stop_reason: stop,
  usage,
});

/** «Mis datos …» guarda los datos; después de guardarlos, propone el turno de `target`. */
const llm: LlmClient = {
  create({ messages }) {
    const last = messages.at(-1)?.content;
    const result = Array.isArray(last)
      ? last.find((b): b is LlmToolResultBlock => b.type === 'tool_result')
      : undefined;
    if (result) {
      const body = JSON.parse(result.content) as Record<string, unknown>;
      if (body.guardado) {
        const input = { servicio: 1, profesional: 1, ...target };
        return Promise.resolve(
          reply([{ type: 'tool_use', id: 'tu_2', name: 'proponer_turno', input }], 'tool_use'),
        );
      }
      return Promise.resolve(reply([{ type: 'text', text: 'Algo falló' }], 'end_turn'));
    }
    const text = typeof last === 'string' ? last : '';
    // «cancelá el N» y «cambiá el N» (a `target`) proponen; el botón decide.
    const cancel = /cancelá el (\d+)/.exec(text);
    if (cancel) {
      const input = { turno: Number(cancel[1]) };
      return Promise.resolve(
        reply([{ type: 'tool_use', id: 'tu_3', name: 'cancelar_turno', input }], 'tool_use'),
      );
    }
    const change = /cambiá el (\d+)/.exec(text);
    if (change) {
      const input = { turno: Number(change[1]), ...target };
      return Promise.resolve(
        reply([{ type: 'tool_use', id: 'tu_4', name: 'cambiar_turno', input }], 'tool_use'),
      );
    }
    const email = /mail (\S+)/.exec(text)?.[1] ?? '';
    const input = {
      nombre: 'Lucía Pérez',
      mail: email,
      telefono: '+54 351 555-0000',
      respuestas: [],
    };
    return Promise.resolve(
      reply([{ type: 'tool_use', id: 'tu_1', name: 'guardar_mis_datos', input }], 'tool_use'),
    );
  },
};

let code: string;
let owner: ReturnType<typeof request.agent>;
let base: string;
let serviceId: string;
let resourceId: string;

async function linkSentTo(email: string, path: string) {
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes(path));
  if (!mail) throw new Error(`No llegó el mail con ${path} a ${email}`);
  return /token=([\w-]+)/.exec(mail.text)?.[1] ?? '';
}

/** Negocio con un servicio de 30 min y una profesional que atiende todos los días. */
async function bookableBusiness() {
  const email = `duenia-${randomUUID()}@example.com`;
  owner = request.agent(app);
  await owner.post('/api/v1/auth/register').send({ name: 'Dueña', email, password }).expect(202);
  const token = await linkSentTo(email, '/verificar-mail');
  await owner.post('/api/v1/auth/verify-email').send({ token }).expect(200);
  const created = await owner
    .post('/api/v1/businesses')
    .send({ name: 'Peluquería Bot', slug, timezone: TZ })
    .expect(201);
  base = `/api/v1/businesses/${created.body.business.id as string}`;
  await owner
    .patch(`${base}/settings`)
    .send({ minNoticeMinutes: 0, slotIntervalMinutes: 30, maxActiveBookingsPerCustomer: 5 })
    .expect(200);
  const service = await owner
    .post(`${base}/services`)
    .send({ name: 'Corte', durationMinutes: 30, priceCents: 800000 })
    .expect(201);
  const resource = await owner.post(`${base}/resources`).send({ name: 'Ana' }).expect(201);
  serviceId = service.body.id as string;
  resourceId = resource.body.id as string;
  await owner
    .put(`${base}/resources/${resourceId}/services`)
    .send({ serviceIds: [serviceId] })
    .expect(200);
  await owner
    .put(`${base}/resources/${resourceId}/availability`)
    .send({
      rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    })
    .expect(200);
}

function chat(sessionId: string, body: { text?: string; choice?: string }) {
  if (!sessions.includes(sessionId)) sessions.push(sessionId);
  return (
    request(app)
      .post('/api/v1/demo/chat')
      .set(DEMO_CODE_HEADER, code)
      // El chat tiene tope de 10 por minuto por IP: cada llamada, con la suya.
      .set('X-Forwarded-For', `10.${randomInt(256)}.${randomInt(256)}.${randomInt(256)}`)
      .send({ sessionId, ...body })
      .expect(200)
  );
}

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({
    db,
    queue,
    mails,
    demoChat: (services) =>
      createDemoChat({
        db,
        llm,
        model: 'fake',
        data: createDemoBotData({ ...services, slug }),
        budgetUsd: 100,
        maxPerSession: 20,
        logger,
        slug,
      }),
  });
  for (const [name, handler] of Object.entries(built.jobHandlers)) {
    await queue.register(name, handler);
  }
  app = built.app;
  code = generateDemoCode();
  await db
    .insertInto('demo_invites')
    .values({
      code_hash: hashDemoCode(code),
      kind: 'bot',
      label: `reserva ${run}`,
      expires_at: new Date(Date.now() + 86_400_000),
      max_uses: 50,
    })
    .execute();
  await bookableBusiness();
});

afterAll(async () => {
  if (sessions.length) {
    await db.deleteFrom('bot_sessions').where('id', 'in', sessions).execute();
  }
  await db.deleteFrom('demo_invites').where('label', '=', `reserva ${run}`).execute();
  await queue.stop();
  await db.destroy();
});

describe('reservar por el bot', () => {
  it('el botón reserva como la página pública: agenda, mail, doble turno e idempotencia', async () => {
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const free = await request(app)
      .get(`/api/v1/public/businesses/${slug}/availability`)
      .query({ serviceId, from: day, to: day })
      .expect(200);
    const startsAt = (free.body.slots as { startsAt: string }[])[0]?.startsAt ?? '';
    expect(startsAt).not.toBe('');
    const at = new Date(startsAt);
    target.dia = at.toLocaleDateString('en-CA', { timeZone: TZ });
    target.hora = at.toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: TZ,
    });

    const sessionId = randomUUID();
    const email = `lucia-${run}-${randomUUID().slice(0, 4)}@example.com`;
    const proposed = await chat(sessionId, { text: `Mis datos: mail ${email}, tel 351 555-0000` });
    expect(proposed.body.reply).toMatchObject({
      kind: 'buttons',
      buttons: [{ id: 'reservar:1' }, { id: 'no' }],
    });
    // Sin botón no se creó nada.
    const before = await owner.get(`${base}/bookings`).query({ date: target.dia }).expect(200);
    expect(ofEmail(before.body.data, email)).toHaveLength(0);

    const done = await chat(sessionId, { choice: 'reservar:1' });
    expect(done.body.reply.body).toMatch(/Reservé el turno 1/);
    const agenda = await owner.get(`${base}/bookings`).query({ date: target.dia }).expect(200);
    expect(ofEmail(agenda.body.data, email)).toHaveLength(1);
    expect(ofEmail(agenda.body.data, email)[0]).toMatchObject({ customer: { email } });
    expect(await linkSentTo(email, '/turnos/ver?token=')).not.toBe('');

    // Repetir el botón no duplica.
    const again = await chat(sessionId, { choice: 'reservar:1' });
    expect(again.body.reply.body).toMatch(/ya estaba reservado/);
    const after = await owner.get(`${base}/bookings`).query({ date: target.dia }).expect(200);
    expect(ofEmail(after.body.data, email)).toHaveLength(1);

    // Una reserva pública al mismo horario choca con la del bot.
    const taken = await request(app)
      .post('/api/v1/public/bookings')
      .set('Idempotency-Key', randomUUID())
      .set('X-Forwarded-For', '10.9.9.9')
      .send({
        businessSlug: slug,
        serviceId,
        resourceId,
        startsAt,
        customer: { name: 'Otro', email: `otro-${run}@example.com`, phone: '+54 351 555-1111' },
      })
      .expect(409);
    expect(taken.body.error.code).toBe('SLOT_TAKEN');

    // El panel «Lo que ve el negocio» la muestra marcada, sin datos personales completos.
    const view = await request(app)
      .get('/api/v1/demo/business-view')
      .set(DEMO_CODE_HEADER, code)
      .query({ sessionId })
      .expect(200);
    expect(view.body.bookings).toEqual([
      expect.objectContaining({
        startsAt: iso(startsAt),
        customer: 'Lucía P.',
        resource: 'Ana',
        chatTurn: 1,
      }),
    ]);
    expect(JSON.stringify(view.body)).not.toContain(email);

    // Otra pestaña ve el turno, pero no como suyo; sin código no hay panel.
    const other = await request(app)
      .get('/api/v1/demo/business-view')
      .set(DEMO_CODE_HEADER, code)
      .query({ sessionId: randomUUID() })
      .expect(200);
    expect(other.body.bookings[0]?.chatTurn).toBeNull();
    await request(app)
      .get('/api/v1/demo/business-view')
      .query({ sessionId })
      .expect((res) => expect(res.status).toBeGreaterThanOrEqual(400));
  });
});

describe('cancelar y cambiar por el bot', () => {
  /** Horarios libres de un día, y `target` apuntando al que se elija. */
  async function freeSlots(daysAhead: number) {
    const day = new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
    const free = await request(app)
      .get(`/api/v1/public/businesses/${slug}/availability`)
      .query({ serviceId, from: day, to: day })
      .expect(200);
    return (free.body.slots as { startsAt: string }[]).map((s) => s.startsAt);
  }
  function aim(startsAt: string) {
    const at = new Date(startsAt);
    target.dia = at.toLocaleDateString('en-CA', { timeZone: TZ });
    target.hora = at.toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: TZ,
    });
  }
  async function mine(sessionId: string) {
    const view = await request(app)
      .get('/api/v1/demo/business-view')
      .set(DEMO_CODE_HEADER, code)
      .query({ sessionId })
      .expect(200);
    return (view.body.bookings as { chatTurn: number | null }[]).filter((b) => b.chatTurn);
  }

  it('cambia y cancela con botón solo los turnos de la conversación, con las reglas del enlace', async () => {
    const [first = '', second = ''] = await freeSlots(4);
    expect(second).not.toBe('');
    const sessionId = randomUUID();
    const email = `cambia-${run}@example.com`;
    aim(first);
    await chat(sessionId, { text: `Mis datos: mail ${email}, tel 351 555-0000` });
    await chat(sessionId, { choice: 'reservar:1' });
    expect(await mine(sessionId)).toEqual([
      expect.objectContaining({ startsAt: iso(first), chatAction: 'BOOKED', chatLatest: true }),
    ]);

    // Otra conversación no ve ni toca el turno (ni con el botón ni por el modelo).
    const intruder = randomUUID();
    const foreign = await chat(intruder, { choice: 'cancelar:1' });
    expect(foreign.body.reply.body).toMatch(/No encuentro ese turno/);
    const byText = await chat(intruder, { text: 'cancelá el 1' });
    expect(byText.body.reply.kind).toBe('text');
    expect(await mine(intruder)).toEqual([]);
    expect(await mine(sessionId)).toEqual([
      expect.objectContaining({ startsAt: iso(first), status: 'CONFIRMED' }),
    ]);

    // Cambiar: el texto propone, el botón lo pasa y avisa por mail.
    aim(second);
    const proposed = await chat(sessionId, { text: 'cambiá el 1' });
    expect(proposed.body.reply).toMatchObject({
      kind: 'buttons',
      buttons: [{ id: 'cambiar:1' }, { id: 'mantener:1' }],
    });
    expect(await mine(sessionId)).toEqual([expect.objectContaining({ startsAt: iso(first) })]);
    const moved = await chat(sessionId, { choice: 'cambiar:1' });
    expect(moved.body.reply.body).toMatch(/Pasé el turno 1/);
    expect(await mine(sessionId)).toEqual([
      expect.objectContaining({
        startsAt: iso(second),
        status: 'CONFIRMED',
        chatAction: 'RESCHEDULED',
        chatLatest: true,
      }),
    ]);
    await queue.drain();
    expect(mails.sent.filter((m) => m.to === email).length).toBeGreaterThanOrEqual(2);

    // Anticipación: dentro del plazo para cancelar, el cliente ya no lo cambia.
    await owner.patch(`${base}/settings`).send({ cancelMinHours: 720 }).expect(200);
    try {
      aim(first);
      await chat(sessionId, { text: 'cambiá el 1' });
      const late = await chat(sessionId, { choice: 'cambiar:1' });
      expect(late.body.reply.body).toMatch(/ya no se puede cambiar/);
      expect(await mine(sessionId)).toEqual([expect.objectContaining({ startsAt: iso(second) })]);
    } finally {
      await owner.patch(`${base}/settings`).send({ cancelMinHours: 0 }).expect(200);
    }

    // Cancelar: «No, mantenerlo» no toca nada; «Sí, cancelar» lo cancela.
    await chat(sessionId, { text: 'cancelá el 1' });
    await chat(sessionId, { choice: 'mantener:1' });
    expect(await mine(sessionId)).toEqual([expect.objectContaining({ status: 'CONFIRMED' })]);
    const cancelled = await chat(sessionId, { choice: 'cancelar:1' });
    expect(cancelled.body.reply.body).toMatch(/cancelé el turno 1/);
    expect(await mine(sessionId)).toEqual([
      expect.objectContaining({ status: 'CANCELLED', chatAction: 'CANCELLED', chatLatest: true }),
    ]);
    // Un turno cancelado ya no se vuelve a cancelar.
    const again = await chat(sessionId, { choice: 'cancelar:1' });
    expect(again.body.reply.body).not.toMatch(/cancelé/);
  });
});
