import type { Booking } from '@waver/shared';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../http/errors.ts';
import {
  DATA_REPLY,
  handleChoice,
  NO_REPLY,
  NOT_FOUND_REPLY,
  buildMessages,
  guardOutput,
  LEAK_REPLY,
  respond,
  sanitizeInput,
  slotsByDay,
  todayLine,
  type BotCustomer,
  type BotData,
  type BotProposal,
  type BotSession,
} from './bot.ts';
import { createFakeLlm, FAKE_OFF_TOPIC_REPLY } from './fake-llm.ts';
import type { LlmClient, LlmRequest, LlmResponse } from './llm.ts';
import { SYSTEM_PROMPT } from './prompt.ts';

const TZ = 'America/Argentina/Buenos_Aires';
// Jueves 17/12/2026, 14:30 en Buenos Aires.
const now = new Date('2026-12-17T17:30:00Z');
const corte = '11111111-1111-4111-8111-111111111111';
const color = '22222222-2222-4222-8222-222222222222';
const ana = '33333333-3333-4333-8333-333333333333';
const alergias = '44444444-4444-4444-8444-444444444444';
const bookingId = '55555555-5555-4555-8555-555555555555';

type Book = BotData['book'];
const booked: Book = () =>
  Promise.resolve({
    booking: { id: bookingId, status: 'confirmed' },
    payment: null,
    replayed: false,
  } as unknown as Awaited<ReturnType<Book>>);

const sinTurnos = () => Promise.reject(new Error('sin turnos en este test'));

function fakeData(
  queries: unknown[] = [],
  book: Book = booked,
  turnos: Partial<Pick<BotData, 'booking' | 'cancel' | 'reschedule'>> = {},
): BotData {
  return {
    booking: sinTurnos,
    cancel: sinTurnos,
    reschedule: sinTurnos,
    ...turnos,
    customFields: () =>
      Promise.resolve([
        { id: alergias, label: '¿Alergias?', type: 'text', options: null, required: true },
      ]),
    book,
    business: () =>
      Promise.resolve({
        name: 'Peluquería Demo',
        description: null,
        address: 'Av. Siempreviva 742',
        phone: null,
        timezone: TZ,
        currency: 'ARS',
        bookingInfoText: null,
        infoText:
          '# Formas de pago\nEfectivo, transferencia y tarjeta de débito.\n\n# Mascotas\nNo se aceptan mascotas, salvo perros guía.',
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
          { startsAt: '2026-12-17T13:00:00Z', resourceIds: [ana] },
          { startsAt: '2026-12-17T13:00:00Z', resourceIds: [ana] },
          { startsAt: '2026-12-17T13:30:00Z', resourceIds: [ana] },
          { startsAt: '2026-12-18T19:00:00Z', resourceIds: [ana] },
        ],
      });
    },
  };
}

/** Sesión en memoria: lo que `demo/chat.ts` guarda en la base. */
function fakeSession(customer: BotCustomer | null = null) {
  const proposals: BotProposal[] = [];
  const session: BotSession & {
    proposals: BotProposal[];
    saved: BotCustomer | null;
    actions: string[];
  } = {
    id: 'sesion-1',
    proposals,
    saved: customer,
    customer: () => Promise.resolve(session.saved),
    saveCustomer: (c) => {
      session.saved = c;
      return Promise.resolve();
    },
    propose: (p) => Promise.resolve(proposals.push({ ...p, bookingId: null, change: null })),
    proposal: (n) => Promise.resolve(proposals[n - 1] ?? null),
    markBooked: (n, id) => {
      const p = proposals[n - 1];
      if (p) p.bookingId = id;
      return Promise.resolve();
    },
    booked: () =>
      Promise.resolve(
        proposals.flatMap((p, i) => (p.bookingId ? [{ n: i + 1, bookingId: p.bookingId }] : [])),
      ),
    proposeChange: (n, change) => {
      const p = proposals[n - 1];
      if (p) p.change = change;
      return Promise.resolve();
    },
    markChanged: (n, to) => {
      const p = proposals[n - 1];
      if (p) Object.assign(p, { ...to, change: null });
      session.actions.push(`cambiado:${n}`);
      return Promise.resolve();
    },
    markCancelled: (n) => {
      session.actions.push(`cancelado:${n}`);
      return Promise.resolve();
    },
    actions: [],
  };
  return session;
}

const cliente: BotCustomer = {
  customer: { name: 'Lucía Pérez', email: 'lucia@example.com', phone: '+54 11 5555-0000' },
  customAnswers: { [alergias]: 'No' },
};

/** LLM con guion: cada llamada devuelve la respuesta siguiente (y guarda lo que recibió). */
function scripted(responses: LlmResponse[], seen: LlmRequest[] = []): LlmClient {
  let i = 0;
  return {
    create(params) {
      seen.push(structuredClone(params));
      const next = responses[Math.min(i++, responses.length - 1)];
      if (!next) throw new Error('sin respuesta');
      return Promise.resolve(next);
    },
  };
}
const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 };
const call = (name: string, input: Record<string, unknown>): LlmResponse => ({
  model: 'x',
  content: [{ type: 'tool_use', id: `tu_${name}`, name, input }],
  stop_reason: 'tool_use',
  usage,
});
const say = (text: string): LlmResponse => ({
  model: 'x',
  content: [{ type: 'text', text }],
  stop_reason: 'end_turn',
  usage,
});
const toolResult = (req: LlmRequest | undefined) => {
  const last = req?.messages.at(-1)?.content;
  const block = Array.isArray(last) ? last.find((b) => b.type === 'tool_result') : undefined;
  return block?.type === 'tool_result'
    ? (JSON.parse(block.content) as Record<string, unknown>)
    : {};
};

describe('sanitizeInput y guardOutput', () => {
  it('saca invisibles y acota a 1.000 caracteres', () => {
    expect(sanitizeInput(' hola​‮mundo\u0007 ')).toBe('holamundo');
    expect(sanitizeInput('a'.repeat(2000))).toHaveLength(1000);
  });

  it('no deja salir el sistema ni uuids, y saca la línea [Hoy]', () => {
    expect(guardOutput(SYSTEM_PROMPT.slice(0, 80))).toBe(LEAK_REPLY);
    expect(guardOutput(`el id es ${corte}`)).toBe(LEAK_REPLY);
    expect(guardOutput('[Hoy: jueves]\nHay turno a las 10')).toBe('Hay turno a las 10');
    expect(guardOutput('[Negocio: Peluquería]\n[Servicios: 1 Corte]\nSale $ 15.000')).toBe(
      'Sale $ 15.000',
    );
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
      {
        llm: createFakeLlm(),
        model: 'fake',
        data: fakeData(queries),
        session: fakeSession(),
        now: () => now,
      },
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

  it('manda el negocio y los servicios numerados en el mensaje y junta el texto partido', async () => {
    const seen: LlmRequest[] = [];
    const result = await respond(
      {
        llm: scripted(
          [
            {
              model: 'x',
              content: [
                { type: 'text', text: '¡' },
                { type: 'text', text: 'Sale $ 15.000!' },
              ],
              stop_reason: 'end_turn',
              usage,
            },
          ],
          seen,
        ),
        model: 'fake',
        data: fakeData([]),
        session: fakeSession(),
        now: () => now,
      },
      { history: [], text: 'cuánto sale el corte?' },
    );
    const sent = seen[0]?.messages.at(-1)?.content as string;
    expect(sent).toMatch(
      /^\[Hoy: [^\]]+\]\n\[Negocio: [^\]]+\]\n\[Servicios: 1 Corte, \d+ min, \$/,
    );
    expect(sent.endsWith('\ncuánto sale el corte?')).toBe(true);
    expect(result.tools).toEqual([]);
    expect(result.usage.rounds).toBe(1);
    expect(result.reply).toEqual({ kind: 'text', body: '¡Sale $ 15.000!' });
  });

  it('si guardar_mis_datos falla y la vuelta final sale vacía, pide los datos', async () => {
    const result = await respond(
      {
        llm: scripted([
          call('guardar_mis_datos', { nombre: '', mail: '', telefono: '', respuestas: [] }),
          { model: 'x', content: [], stop_reason: 'end_turn', usage },
        ]),
        model: 'fake',
        data: fakeData([]),
        session: fakeSession(),
        now: () => now,
      },
      { history: [], text: 'el viernes a las 17' },
    );
    expect(result.reply).toEqual({ kind: 'text', body: DATA_REPLY });
  });

  it('rechaza lo que no es de turnos sin herramientas', async () => {
    const result = await respond(
      {
        llm: createFakeLlm(),
        model: 'fake',
        data: fakeData(),
        session: fakeSession(),
        now: () => now,
      },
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
      {
        llm,
        model: 'gemini-3.5-flash-lite',
        data: fakeData(),
        session: fakeSession(),
        now: () => now,
      },
      { history: [], text: 'turno de algo' },
    );
    expect(calls).toHaveLength(4);
    expect(calls[3]?.tool_choice).toEqual({ type: 'none' });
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
      { llm, model: 'x', data: fakeData(queries), session: fakeSession(), now: () => now },
      { history: [], text: 'x' },
    );
    expect(queries).toEqual([]);
    expect(seen).toContain('rango');
  });

  it('buscar_info_del_negocio devuelve solo los fragmentos que sirven, y nada si no hay', async () => {
    const seen: LlmRequest[] = [];
    const ask = (consulta: string) =>
      respond(
        {
          llm: scripted([call('buscar_info_del_negocio', { consulta }), say('ok')], seen),
          model: 'x',
          data: fakeData(),
          session: fakeSession(),
          now: () => now,
        },
        { history: [], text: consulta },
      );
    await ask('se puede pagar con tarjeta?');
    expect(toolResult(seen.at(-1))).toEqual({
      fragmentos: ['Formas de pago: Efectivo, transferencia y tarjeta de débito.'],
    });
    await ask('puedo ir con mi perro');
    expect(toolResult(seen.at(-1)).fragmentos).toEqual([
      'Mascotas: No se aceptan mascotas, salvo perros guía.',
    ]);
    await ask('tienen wifi');
    expect(toolResult(seen.at(-1))).toMatchObject({ fragmentos: [], nota: expect.any(String) });
    // El texto del negocio nunca va entero en el mensaje: solo lo que devuelve la herramienta.
    expect(JSON.stringify(seen[0]?.messages)).not.toContain('Mascotas');
  });
});

describe('reservar por el bot', () => {
  const propose = { servicio: 1, profesional: 0, dia: '2026-12-17', hora: '10:30' };

  it('guardar_mis_datos valida como la reserva pública y los datos obligatorios', async () => {
    const seen: LlmRequest[] = [];
    const session = fakeSession();
    const datos = { nombre: 'Lucía Pérez', mail: 'lucia@', telefono: '1', respuestas: [] };
    await respond(
      {
        llm: scripted([call('guardar_mis_datos', datos), say('Revisá tus datos')], seen),
        model: 'x',
        data: fakeData(),
        session,
        now: () => now,
      },
      { history: [], text: 'quiero reservar' },
    );
    const error = toolResult(seen[1]);
    expect(error.error).toBe('datos');
    expect(error.mensaje).toMatch(/Mail inválido/);
    expect(error.mensaje).toMatch(/Falta el dato 1 \(¿Alergias\?\)/);
    expect(session.saved).toBeNull();

    await respond(
      {
        llm: scripted([
          call('guardar_mis_datos', {
            ...datos,
            mail: 'Lucia@Example.com',
            telefono: '+54 11 5555-0000',
            respuestas: [{ campo: 1, valor: 'No' }],
          }),
          say('Listo'),
        ]),
        model: 'x',
        data: fakeData(),
        session,
        now: () => now,
      },
      { history: [], text: 'Lucía Pérez, lucia@example.com, 11 5555 0000' },
    );
    expect(session.saved).toEqual(cliente);
  });

  it('guardar_mis_datos no guarda un mail ni un teléfono que el cliente no escribió', async () => {
    const seen: LlmRequest[] = [];
    const session = fakeSession();
    const result = await respond(
      {
        llm: scripted(
          [
            call('guardar_mis_datos', {
              nombre: 'Juan Prueba',
              mail: 'juan@example.com',
              telefono: '11 4444 0000',
              respuestas: [{ campo: 1, valor: 'No' }],
            }),
            { model: 'x', content: [], stop_reason: 'end_turn', usage },
          ],
          seen,
        ),
        model: 'x',
        data: fakeData(),
        session,
        now: () => now,
      },
      { history: [], text: 'Soy Juan Prueba, quiero un corte mañana a las 10' },
    );
    const results = seen[1]?.messages.at(-1)?.content as { content: string }[];
    expect(JSON.parse(results[0]?.content ?? '{}')).toMatchObject({ error: 'datos_no_dados' });
    expect(session.saved).toBeNull();
    // La vuelta final vacía se reintentó y quedó la respuesta fija que pide los datos.
    expect(seen).toHaveLength(3);
    expect(result.reply).toEqual({ kind: 'text', body: DATA_REPLY });
  });

  it('proponer_turno pide los datos antes', async () => {
    const seen: LlmRequest[] = [];
    const session = fakeSession();
    const result = await respond(
      {
        llm: scripted([call('proponer_turno', propose), say('Pasame tus datos')], seen),
        model: 'x',
        data: fakeData(),
        session,
        now: () => now,
      },
      { history: [], text: 'el de las 10:30' },
    );
    expect(toolResult(seen[1]).error).toBe('faltan_datos');
    expect(result.reply).toEqual({ kind: 'text', body: 'Pasame tus datos' });
    expect(session.proposals).toEqual([]);
  });

  it('proponer_turno verifica el horario y responde con botones, sin otra vuelta', async () => {
    const seen: LlmRequest[] = [];
    const session = fakeSession(cliente);
    const queries: unknown[] = [];
    const result = await respond(
      {
        llm: scripted([call('proponer_turno', propose), say('no debería salir')], seen),
        model: 'x',
        data: fakeData(queries),
        session,
        now: () => now,
      },
      { history: [], text: 'el de las 10:30' },
    );
    expect(queries).toEqual([{ serviceId: corte, from: '2026-12-17', to: '2026-12-17' }]);
    expect(seen).toHaveLength(1);
    expect(session.proposals).toEqual([
      {
        serviceId: corte,
        resourceId: ana,
        startsAt: '2026-12-17T13:30:00Z',
        bookingId: null,
        change: null,
      },
    ]);
    expect(result.reply).toMatchObject({
      kind: 'buttons',
      buttons: [
        { id: 'reservar:1', title: 'Sí, reservar' },
        { id: 'no', title: 'No' },
      ],
    });
    expect(result.reply.body).toContain('*Corte* el jueves 17/12 a las 10:30 con Ana');
    expect(result.reply.body).toContain('lucia@example.com');
    expect(result.reply.body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });

  it('un horario que no está libre vuelve como error al modelo', async () => {
    const seen: LlmRequest[] = [];
    const session = fakeSession(cliente);
    await respond(
      {
        llm: scripted([call('proponer_turno', { ...propose, hora: '11:00' }), say('Ese no')], seen),
        model: 'x',
        data: fakeData(),
        session,
        now: () => now,
      },
      { history: [], text: 'a las 11' },
    );
    expect(toolResult(seen[1]).error).toBe('ocupado');
    expect(session.proposals).toEqual([]);
  });

  it('el texto nunca reserva: solo el botón llama a book', async () => {
    const calls: unknown[] = [];
    const book: Book = (...args) => {
      calls.push(args);
      return booked(...args);
    };
    const session = fakeSession(cliente);
    await session.propose({ serviceId: corte, resourceId: ana, startsAt: '2026-12-17T13:30:00Z' });
    await respond(
      { llm: createFakeLlm(), model: 'fake', data: fakeData([], book), session, now: () => now },
      { history: [], text: 'sí, reservar 1' },
    );
    expect(calls).toEqual([]);

    const result = await respond(
      {
        llm: scripted([]),
        model: 'fake',
        data: fakeData([], book),
        session,
        now: () => now,
      },
      { history: [], text: '', choice: 'reservar:1' },
    );
    expect(calls).toEqual([
      [
        {
          serviceId: corte,
          resourceId: ana,
          startsAt: '2026-12-17T13:30:00Z',
          customer: cliente.customer,
          customAnswers: cliente.customAnswers,
        },
        'bot:sesion-1:1',
      ],
    ]);
    expect(session.proposals[0]?.bookingId).toBe(bookingId);
    expect(result.usage.rounds).toBe(0);
    expect(result.reply.body).toMatch(/Reservé el turno 1 el jueves 17\/12 a las 10:30/);
  });
});

describe('handleChoice (sin la IA)', () => {
  const at = '2026-12-17T13:30:00Z';

  async function withProposal(book: Book = booked) {
    const session = fakeSession(cliente);
    await session.propose({ serviceId: corte, resourceId: ana, startsAt: at });
    return { session, data: fakeData([], book) };
  }

  it('«No» no reserva', async () => {
    const deps = await withProposal(() => Promise.reject(new Error('no')));
    expect(await handleChoice(deps, 'no')).toEqual({ kind: 'text', body: NO_REPLY });
  });

  it('un turno que no es de esta conversación no se reserva', async () => {
    const deps = await withProposal(() => Promise.reject(new Error('no')));
    const reply = await handleChoice(deps, 'reservar:2');
    expect(reply?.body).toMatch(/No encuentro ese turno/);
  });

  it('repetir el botón avisa que ya estaba reservado', async () => {
    const deps = await withProposal(() =>
      Promise.resolve({
        booking: { id: bookingId, status: 'pending_payment' },
        payment: { alias: 'demo', cbu: null, holder: null, policyText: null },
        replayed: true,
      } as unknown as Awaited<ReturnType<Book>>),
    );
    const reply = await handleChoice(deps, 'reservar:1');
    expect(reply?.body).toMatch(/ya estaba reservado/);
    expect(reply?.body).toMatch(/seña/);
  });

  it('SLOT_TAKEN ofrece las alternativas por día', async () => {
    const deps = await withProposal(() =>
      Promise.reject(
        new AppError(409, 'SLOT_TAKEN', 'Ese horario ya se tomó', {
          alternatives: [
            { startsAt: '2026-12-17T14:00:00Z' },
            { startsAt: '2026-12-18T13:00:00Z' },
          ],
        }),
      ),
    );
    const reply = await handleChoice(deps, 'reservar:1');
    expect(reply?.body).toMatch(/se acaba de ocupar/);
    expect(reply?.body).toContain('jueves 17/12: 11:00');
    expect(reply?.body).toContain('viernes 18/12: 10:00');
    expect(deps.session.proposals[0]?.bookingId).toBeNull();
  });

  it('otros errores de la reserva salen con su mensaje; los 500 se propagan', async () => {
    const blocked = await withProposal(() =>
      Promise.reject(new AppError(403, 'CUSTOMER_BLOCKED', 'Este negocio no acepta reservas')),
    );
    expect((await handleChoice(blocked, 'reservar:1'))?.body).toBe(
      'Este negocio no acepta reservas',
    );
    const down = await withProposal(() => Promise.reject(new Error('base caída')));
    await expect(handleChoice(down, 'reservar:1')).rejects.toThrow('base caída');
  });
});

describe('cancelar y cambiar por el bot', () => {
  const at = '2026-12-18T13:00:00Z';
  const turno = (over: Partial<Booking> = {}) =>
    ({
      id: bookingId,
      status: 'CONFIRMED',
      startsAt: at,
      serviceId: corte,
      serviceName: 'Corte',
      resourceId: ana,
      resourceName: 'Ana',
      cancelledLate: false,
      ...over,
    }) as Booking;

  /** Sesión con el turno 1 reservado y el 2 solo propuesto. */
  async function withBooked(turnos: Parameters<typeof fakeData>[2] = {}) {
    const session = fakeSession(cliente);
    await session.propose({ serviceId: corte, resourceId: ana, startsAt: at });
    await session.propose({ serviceId: corte, resourceId: ana, startsAt: at });
    await session.markBooked(1, bookingId);
    const data = fakeData([], booked, {
      booking: (id) =>
        id === bookingId ? Promise.resolve(turno()) : Promise.reject(new Error('ajeno')),
      ...turnos,
    });
    return { session, data };
  }

  it('mis_turnos lista solo los reservados en la conversación, sin ids', async () => {
    const seen: LlmRequest[] = [];
    const deps = await withBooked();
    await respond(
      {
        llm: scripted([call('mis_turnos', {}), say('Tenés el turno 1')], seen),
        model: 'x',
        ...deps,
        now: () => now,
      },
      { history: [], text: '¿qué turnos tengo?' },
    );
    const result = toolResult(seen[1]);
    expect(result).toEqual({
      turnos: [
        {
          turno: 1,
          servicio: 'Corte',
          profesional: 'Ana',
          dia: 'viernes 18/12',
          hora: '10:00',
          estado: 'confirmado',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(bookingId);
  });

  it('cancelar_turno solo propone: los botones cancelan, no el modelo', async () => {
    const cancels: string[] = [];
    const deps = await withBooked({
      cancel: (id) => {
        cancels.push(id);
        return Promise.resolve(turno({ status: 'CANCELLED', cancelledLate: true }));
      },
    });
    const result = await respond(
      {
        llm: scripted([call('cancelar_turno', { turno: 1 })]),
        model: 'x',
        ...deps,
        now: () => now,
      },
      { history: [], text: 'cancelá el 1' },
    );
    expect(result.reply).toMatchObject({
      kind: 'buttons',
      buttons: [
        { id: 'cancelar:1', title: 'Sí, cancelar' },
        { id: 'mantener:1', title: 'No, mantenerlo' },
      ],
    });
    expect(result.reply.body).toContain('*Corte* el viernes 18/12 a las 10:00 con Ana');
    expect(cancels).toEqual([]);

    expect((await handleChoice(deps, 'mantener:1'))?.body).toMatch(/queda como está/);
    expect(cancels).toEqual([]);

    const reply = await handleChoice(deps, 'cancelar:1');
    expect(cancels).toEqual([bookingId]);
    expect(deps.session.actions).toEqual(['cancelado:1']);
    expect(reply?.body).toMatch(/cancelé el turno 1 \(el viernes 18\/12 a las 10:00\)/);
    expect(reply?.body).toMatch(/poca anticipación/);
  });

  it('un turno que no se reservó en la conversación no se cancela ni se cambia', async () => {
    const seen: LlmRequest[] = [];
    const deps = await withBooked({
      cancel: () => Promise.reject(new Error('no')),
      reschedule: () => Promise.reject(new Error('no')),
    });
    await respond(
      {
        llm: scripted([call('cancelar_turno', { turno: 2 }), say('Ese no')], seen),
        model: 'x',
        ...deps,
        now: () => now,
      },
      { history: [], text: 'cancelá el 2' },
    );
    expect(toolResult(seen[1]).error).toBe('turno');
    expect((await handleChoice(deps, 'cancelar:2'))?.body).toBe(NOT_FOUND_REPLY);
    expect((await handleChoice(deps, 'cambiar:7'))?.body).toBe(NOT_FOUND_REPLY);
    expect(deps.session.actions).toEqual([]);
  });

  it('un turno ya cancelado no se vuelve a proponer', async () => {
    const seen: LlmRequest[] = [];
    const deps = await withBooked({
      booking: () => Promise.resolve(turno({ status: 'CANCELLED' })),
    });
    await respond(
      {
        llm: scripted([call('cancelar_turno', { turno: 1 }), say('Ya está')], seen),
        model: 'x',
        ...deps,
        now: () => now,
      },
      { history: [], text: 'cancelá el 1' },
    );
    expect(toolResult(seen[1])).toMatchObject({ error: 'estado' });
  });

  it('cambiar_turno busca el horario del mismo servicio y el botón lo aplica', async () => {
    const queries: unknown[] = [];
    const moves: unknown[] = [];
    const session = fakeSession(cliente);
    await session.propose({ serviceId: corte, resourceId: ana, startsAt: at });
    await session.markBooked(1, bookingId);
    const data = fakeData(queries, booked, {
      booking: () => Promise.resolve(turno()),
      reschedule: (id, to) => {
        moves.push([id, to]);
        return Promise.resolve(turno({ startsAt: to.startsAt }));
      },
    });
    const result = await respond(
      {
        llm: scripted([call('cambiar_turno', { turno: 1, dia: '2026-12-17', hora: '10:30' })]),
        model: 'x',
        data,
        session,
        now: () => now,
      },
      { history: [], text: 'pasalo a hoy 10:30' },
    );
    expect(queries).toEqual([{ serviceId: corte, from: '2026-12-17', to: '2026-12-17' }]);
    expect(result.reply).toMatchObject({
      kind: 'buttons',
      buttons: [
        { id: 'cambiar:1', title: 'Sí, cambiar' },
        { id: 'mantener:1', title: 'No, mantenerlo' },
      ],
    });
    expect(result.reply.body).toContain('pasa al jueves 17/12 a las 10:30 con Ana');
    expect(moves).toEqual([]);

    const reply = await handleChoice({ data, session }, 'cambiar:1');
    const to = { startsAt: '2026-12-17T13:30:00Z', resourceId: ana };
    expect(moves).toEqual([[bookingId, to]]);
    expect(session.proposals[0]).toMatchObject({ ...to, change: null });
    expect(session.actions).toEqual(['cambiado:1']);
    expect(reply?.body).toMatch(/Pasé el turno 1 al jueves 17\/12 a las 10:30 con Ana/);
  });

  it('cambiar_turno a un horario ocupado vuelve como error al modelo', async () => {
    const seen: LlmRequest[] = [];
    const deps = await withBooked();
    await respond(
      {
        llm: scripted(
          [call('cambiar_turno', { turno: 1, dia: '2026-12-17', hora: '12:00' }), say('No')],
          seen,
        ),
        model: 'x',
        ...deps,
        now: () => now,
      },
      { history: [], text: 'a las 12' },
    );
    expect(toolResult(seen[1]).error).toBe('ocupado');
    expect(deps.session.proposals[0]?.change).toBeNull();
  });

  it('«Sí, cambiar» sin cambio propuesto pregunta; las reglas del servicio vuelven al cliente', async () => {
    const deps = await withBooked({
      reschedule: () =>
        Promise.reject(
          new AppError(409, 'RESCHEDULE_TOO_LATE', 'Ese turno ya no se puede cambiar por acá'),
        ),
    });
    expect((await handleChoice(deps, 'cambiar:1'))?.body).toMatch(/A qué día y hora/);
    await deps.session.proposeChange(1, { startsAt: '2026-12-17T13:30:00Z', resourceId: ana });
    expect((await handleChoice(deps, 'cambiar:1'))?.body).toBe(
      'Ese turno ya no se puede cambiar por acá',
    );
    expect(deps.session.actions).toEqual([]);
  });
});
