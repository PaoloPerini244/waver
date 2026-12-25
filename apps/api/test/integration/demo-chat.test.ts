import { randomUUID } from 'node:crypto';
import { DEMO_CODE_HEADER } from '@waver/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import type { BotData } from '../../src/modules/bot/bot.ts';
import { createFakeLlm } from '../../src/modules/bot/fake-llm.ts';
import type { LlmClient } from '../../src/modules/bot/llm.ts';
import { BUDGET_REPLY } from '../../src/modules/bot/budget.ts';
import { createDemoChat, LLM_DOWN_REPLY, SESSION_CAP_REPLY } from '../../src/modules/demo/chat.ts';
import { generateDemoCode, hashDemoCode } from '../../src/modules/demo/invites.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
let queue: JobQueue;
const run = randomUUID().slice(0, 8);
const sessions: string[] = [];
const TZ = 'America/Argentina/Buenos_Aires';
const serviceId = randomUUID();

// El bot lee datos fijos: estos tests prueban el endpoint (código, topes, guardado), no la demo.
const data: BotData = {
  booking: () => Promise.reject(new Error('sin turnos')),
  cancel: () => Promise.reject(new Error('sin turnos')),
  reschedule: () => Promise.reject(new Error('sin turnos')),
  business: () =>
    Promise.resolve({
      name: 'Peluquería Demo',
      description: null,
      address: null,
      phone: null,
      timezone: TZ,
      currency: 'ARS',
      bookingInfoText: null,
      infoText: null,
    }),
  catalog: () =>
    Promise.resolve({
      services: [
        { id: serviceId, name: 'Corte', description: null, durationMinutes: 30, priceCents: 100 },
      ],
      resources: [],
    }),
  availability: () =>
    Promise.resolve({
      timezone: TZ,
      slots: [{ startsAt: '2026-12-17T13:00:00Z', resourceIds: [serviceId] }],
    }),
  customFields: () => Promise.resolve([]),
  book: () => Promise.reject(new Error('estos tests no reservan')),
};

function app(
  overrides: { llm?: LlmClient; maxPerSession?: number; budgetUsd?: number; noBot?: boolean } = {},
) {
  return buildTestApp({
    db,
    queue,
    mails: createMemoryMailSender(),
    ...(!overrides.noBot && {
      demoChat: createDemoChat({
        db,
        llm: overrides.llm ?? createFakeLlm(),
        model: 'fake',
        data,
        budgetUsd: overrides.budgetUsd ?? 100,
        maxPerSession: overrides.maxPerSession ?? 20,
        logger,
      }),
    }),
  }).app;
}

async function invite(kind: 'bot' | 'signup', uses = 5) {
  const code = generateDemoCode();
  await db
    .insertInto('demo_invites')
    .values({
      code_hash: hashDemoCode(code),
      kind,
      label: `chat ${run}`,
      expires_at: new Date(Date.now() + 86_400_000),
      max_uses: uses,
    })
    .execute();
  return code;
}

function send(server: ReturnType<typeof app>, code: string | null, text = '¿hay turnos?') {
  const sessionId = randomUUID();
  sessions.push(sessionId);
  return sendIn(server, code, sessionId, text);
}

function sendIn(
  server: ReturnType<typeof app>,
  code: string | null,
  sessionId: string,
  text = '¿hay turnos?',
) {
  if (!sessions.includes(sessionId)) sessions.push(sessionId);
  const req = request(server).post('/api/v1/demo/chat').send({ sessionId, text });
  return code ? req.set(DEMO_CODE_HEADER, code) : req;
}

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
});

afterAll(async () => {
  if (sessions.length) {
    await db.deleteFrom('llm_usage').where('session_id', 'in', sessions).execute();
    await db.deleteFrom('bot_sessions').where('id', 'in', sessions).execute();
  }
  await db.deleteFrom('demo_invites').where('label', '=', `chat ${run}`).execute();
  await queue.stop();
  await db.destroy();
});

describe('POST /api/v1/demo/chat', () => {
  it('sin código, con uno inválido o de crear cuenta: no responde el bot', async () => {
    const server = app();
    await send(server, null).expect(401);
    await send(server, 'WV-0000-0000-0000').expect(401);
    await send(server, await invite('signup')).expect(401);
  });

  it('sin IA configurada responde 503', async () => {
    await send(app({ noBot: true }), await invite('bot')).expect(503);
  });

  it('responde con horarios, gasta un mensaje y guarda la conversación', async () => {
    const code = await invite('bot', 5);
    const sessionId = randomUUID();
    const res = await sendIn(app(), code, sessionId).expect(200);
    expect(res.body).toMatchObject({ remaining: 19, reply: { kind: 'text' } });
    expect(res.body.reply.body).toContain('Horarios libres de Corte');
    const used = await db
      .selectFrom('demo_invites')
      .select('used')
      .where('code_hash', '=', hashDemoCode(code))
      .executeTakeFirstOrThrow();
    expect(used.used).toBe(1);
    const messages = await db
      .selectFrom('bot_messages')
      .select(['direction', 'trace'])
      .where('session_id', '=', sessionId)
      .orderBy('created_at')
      .execute();
    expect(messages.map((m) => m.direction)).toEqual(['in', 'out']);
    expect(messages[1]?.trace).toBeTruthy();
    const usage = await db
      .selectFrom('llm_usage')
      .select('rounds')
      .where('session_id', '=', sessionId)
      .execute();
    expect(usage).toEqual([{ rounds: 3 }]);
  });

  it('un código gastado responde 403', async () => {
    const server = app();
    const code = await invite('bot', 1);
    await send(server, code).expect(200);
    const res = await send(server, code).expect(403);
    expect(res.body.error.code).toBe('DEMO_CODE_EXHAUSTED');
  });

  it('tope de mensajes por sesión', async () => {
    const server = app({ maxPerSession: 2 });
    const code = await invite('bot', 10);
    const sessionId = randomUUID();
    await sendIn(server, code, sessionId).expect(200);
    const second = await sendIn(server, code, sessionId).expect(200);
    expect(second.body.remaining).toBe(0);
    const third = await sendIn(server, code, sessionId).expect(200);
    expect(third.body).toEqual({ reply: { kind: 'text', body: SESSION_CAP_REPLY }, remaining: 0 });
  });

  it('si la IA falla, mensaje fijo y no 500', async () => {
    const llm: LlmClient = { create: () => Promise.reject(new Error('Gemini 503')) };
    const res = await send(app({ llm }), await invite('bot')).expect(200);
    expect(res.body.reply).toEqual({ kind: 'text', body: LLM_DOWN_REPLY });
  });

  it('tope de gasto: mensaje fijo sin llamar a la IA', async () => {
    const create = vi.fn(() => Promise.reject(new Error('no debería llamarse')));
    const res = await send(app({ llm: { create }, budgetUsd: 0 }), await invite('bot')).expect(200);
    expect(res.body.reply).toEqual({ kind: 'text', body: BUDGET_REPLY });
    expect(create).not.toHaveBeenCalled();
  });

  it('con trace: true devuelve la traza y el uso de la IA', async () => {
    const sessionId = randomUUID();
    sessions.push(sessionId);
    const res = await request(app())
      .post('/api/v1/demo/chat')
      .set(DEMO_CODE_HEADER, await invite('bot'))
      .send({ sessionId, text: 'hola', trace: true })
      .expect(200);
    expect(res.body.trace.some((t: { step: string }) => t.step.startsWith('llm_'))).toBe(true);
    expect(res.body.usage).toMatchObject({ model: 'fake', rounds: expect.any(Number) });
  });

  it('10 mensajes por minuto por IP', async () => {
    const server = app();
    const code = await invite('bot', 20);
    for (let i = 0; i < 10; i++) await send(server, code).expect(200);
    await send(server, code).expect(429);
  });
});
