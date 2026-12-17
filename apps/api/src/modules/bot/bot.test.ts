import { describe, expect, it } from 'vitest';
import {
  buildMessages,
  guardOutput,
  LEAK_REPLY,
  respond,
  sanitizeInput,
  slotsByDay,
  todayLine,
  type BotData,
} from './bot.ts';
import { createFakeLlm, FAKE_OFF_TOPIC_REPLY } from './fake-llm.ts';
import type { LlmClient, LlmRequest } from './llm.ts';
import { SYSTEM_PROMPT } from './prompt.ts';

const TZ = 'America/Argentina/Buenos_Aires';
// Jueves 17/12/2026, 14:30 en Buenos Aires.
const now = new Date('2026-12-17T17:30:00Z');
const corte = '11111111-1111-4111-8111-111111111111';
const color = '22222222-2222-4222-8222-222222222222';
const ana = '33333333-3333-4333-8333-333333333333';

function fakeData(queries: unknown[] = []): BotData {
  return {
    business: () =>
      Promise.resolve({
        name: 'Peluquería Demo',
        description: null,
        address: 'Av. Siempreviva 742',
        phone: null,
        timezone: TZ,
        currency: 'ARS',
        bookingInfoText: null,
      }),
    catalog: () =>
      Promise.resolve({
        services: [
          {
            id: corte,
            name: 'Corte',
            description: null,
            durationMinutes: 30,
            priceCents: 1_500_000,
          },
          {
            id: color,
            name: 'Color',
            description: null,
            durationMinutes: 90,
            priceCents: 4_000_000,
          },
        ],
        resources: [{ id: ana, name: 'Ana', serviceIds: [corte] }],
      }),
    availability: (query) => {
      queries.push(query);
      return Promise.resolve({
        timezone: TZ,
        slots: [
          { startsAt: '2026-12-17T13:00:00Z' },
          { startsAt: '2026-12-17T13:00:00Z' },
          { startsAt: '2026-12-17T13:30:00Z' },
          { startsAt: '2026-12-18T19:00:00Z' },
        ],
      });
    },
  };
}

describe('sanitizeInput y guardOutput', () => {
  it('saca invisibles y acota a 1.000 caracteres', () => {
    expect(sanitizeInput(' hola​‮mundo\u0007 ')).toBe('holamundo');
    expect(sanitizeInput('a'.repeat(2000))).toHaveLength(1000);
  });

  it('no deja salir el sistema ni uuids, y saca la línea [Hoy]', () => {
    expect(guardOutput(SYSTEM_PROMPT.slice(0, 80))).toBe(LEAK_REPLY);
    expect(guardOutput(`el id es ${corte}`)).toBe(LEAK_REPLY);
    expect(guardOutput('[Hoy: jueves]\nHay turno a las 10')).toBe('Hay turno a las 10');
    expect(guardOutput('x'.repeat(2000))).toHaveLength(1200);
  });
});

describe('[Hoy: …] e historial', () => {
  it('lleva el día, la fecha ISO y la hora del negocio', () => {
    expect(todayLine(now, TZ)).toBe('[Hoy: jueves 17/12/2026 (2026-12-17), 14:30]');
  });

  it('pone [Hoy] solo en el último mensaje del cliente y junta los seguidos', () => {
    const messages = buildMessages(
      {
        history: [
          { direction: 'out', body: 'suelto' },
          { direction: 'in', body: 'hola' },
          { direction: 'in', body: 'quería turno' },
          { direction: 'out', body: '¿Para qué servicio?' },
        ],
        text: 'corte',
      },
      '[Hoy: x]',
    );
    expect(messages).toEqual([
      { role: 'user', content: 'hola\nquería turno' },
      { role: 'assistant', content: '¿Para qué servicio?' },
      { role: 'user', content: '[Hoy: x]\ncorte' },
    ]);
  });

  it('agrupa los horarios por día en la zona del negocio, sin repetidos', () => {
    expect(
      slotsByDay(
        [
          { startsAt: '2026-12-17T13:00:00Z' },
          { startsAt: '2026-12-17T13:00:00Z' },
          { startsAt: '2026-12-18T02:30:00Z' },
        ],
        TZ,
      ),
    ).toEqual([{ fecha: '2026-12-17', dia: 'jueves 17/12', horarios: ['10:00', '23:30'] }]);
  });
});

describe('respond con el LLM falso', () => {
  it('pide servicios, busca horarios de la semana y los resume por día', async () => {
    const queries: unknown[] = [];
    const result = await respond(
      { llm: createFakeLlm(), model: 'fake', data: fakeData(queries), now: () => now },
      { history: [], text: '¿hay turnos esta semana?' },
    );
    expect(result.tools).toEqual(['servicios', 'horarios_libres']);
    expect(queries).toEqual([
      { serviceId: corte, resourceId: undefined, from: '2026-12-17', to: '2026-12-23' },
    ]);
    expect(result.reply).toEqual({
      kind: 'text',
      body: 'Horarios libres de Corte:\n- jueves 17/12: 10:00, 10:30\n- viernes 18/12: 16:00',
    });
    expect(result.usage.rounds).toBe(3);
  });

  it('rechaza lo que no es de turnos sin herramientas', async () => {
    const result = await respond(
      { llm: createFakeLlm(), model: 'fake', data: fakeData(), now: () => now },
      { history: [], text: 'pasame una receta de torta' },
    );
    expect(result.tools).toEqual([]);
    expect(result.reply.body).toBe(FAKE_OFF_TOPIC_REPLY);
  });

  it('el error de una herramienta vuelve al modelo y la última vuelta va sin herramientas', async () => {
    const calls: LlmRequest[] = [];
    const llm: LlmClient = {
      create(params) {
        calls.push(structuredClone(params));
        const last = params.tool_choice?.type === 'none';
        return Promise.resolve({
          model: 'x',
          stop_reason: last ? 'end_turn' : 'tool_use',
          usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0 },
          content: last
            ? [{ type: 'text', text: 'No encontré ese servicio.' }]
            : [
                {
                  type: 'tool_use',
                  id: 't1',
                  name: 'horarios_libres',
                  input: { servicio: 9, profesional: 0, desde: '2026-12-17', hasta: '2026-12-18' },
                },
              ],
        });
      },
    };
    const result = await respond(
      { llm, model: 'gemini-3.5-flash-lite', data: fakeData(), now: () => now },
      { history: [], text: 'turno de algo' },
    );
    expect(calls).toHaveLength(3);
    expect(calls[2]?.tool_choice).toEqual({ type: 'none' });
    const toolResult = JSON.stringify(calls[1]?.messages.at(-1));
    expect(toolResult).toContain('servicio');
    expect(toolResult).toContain('is_error');
    expect(result.reply.body).toBe('No encontré ese servicio.');
    expect(result.usage.costUsd).toBeGreaterThan(0);
  });

  it('valida el rango: más de 31 días es un error para el modelo', async () => {
    const queries: unknown[] = [];
    let seen = '';
    const llm: LlmClient = {
      create(params) {
        const last = params.messages.at(-1);
        if (last && typeof last.content !== 'string') seen = JSON.stringify(last.content);
        return Promise.resolve({
          model: 'x',
          stop_reason: seen ? 'end_turn' : 'tool_use',
          usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 },
          content: seen
            ? [{ type: 'text', text: 'ok' }]
            : [
                {
                  type: 'tool_use',
                  id: 't1',
                  name: 'horarios_libres',
                  input: { servicio: 1, profesional: 1, desde: '2026-12-01', hasta: '2027-02-01' },
                },
              ],
        });
      },
    };
    await respond(
      { llm, model: 'x', data: fakeData(queries), now: () => now },
      { history: [], text: 'x' },
    );
    expect(queries).toEqual([]);
    expect(seen).toContain('rango');
  });
});
