import { availabilityQuerySchema } from '@waver/shared';
import type { LlmClient, LlmMessage, LlmToolResultBlock } from './llm.ts';
import { costUsd, SYSTEM_PROMPT, TOOLS } from './prompt.ts';

export type { LlmClient } from './llm.ts';

// Copiado de Fasttrack y adaptado a turnos. El bot no conoce el canal ni la base: recibe el
// historial de la conversación y los datos del negocio (`BotData`), y devuelve qué contestar. El
// chat de `/probar` (`demo/chat.ts`) lo llama, guarda los mensajes y registra el gasto.

/** Lo que el bot puede leer del negocio: lo mismo que ve la página pública. */
export interface BotData {
  business(): Promise<{
    name: string;
    description: string | null;
    address: string | null;
    phone: string | null;
    timezone: string;
    currency: string;
    bookingInfoText: string | null;
  }>;
  catalog(): Promise<{
    services: {
      id: string;
      name: string;
      description: string | null;
      durationMinutes: number;
      priceCents: number;
    }[];
    resources: { id: string; name: string; serviceIds: string[] }[];
  }>;
  /** La misma disponibilidad que `GET /public/businesses/:slug/availability`. */
  availability(query: {
    serviceId: string;
    resourceId?: string | undefined;
    from: string;
    to: string;
  }): Promise<{ timezone: string; slots: { startsAt: string }[] }>;
}

export interface BotDeps {
  llm: LlmClient;
  model: string;
  data: BotData;
  /** Vueltas con herramientas por mensaje; después, una última sin herramientas. */
  maxToolRounds?: number;
  now?: () => Date;
}

export interface BotTurn {
  direction: 'in' | 'out';
  body: string;
}

export interface BotInput {
  /** Mensajes anteriores de la conversación, del más viejo al más nuevo (sin el actual). */
  history: BotTurn[];
  text: string;
}

export type BotReply =
  | { kind: 'text'; body: string }
  | { kind: 'buttons'; body: string; buttons: { id: string; title: string }[] };

export interface TraceStep {
  step: string;
  ms: number;
  detail?: string;
}

export interface BotUsage {
  model: string;
  rounds: number;
  costUsd: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface BotResult {
  reply: BotReply;
  trace: TraceStep[];
  /** Herramientas que corrieron (para el set de prueba). */
  tools: string[];
  usage: BotUsage;
}

export const HISTORY_LIMIT = 20;
const MAX_INPUT_CHARS = 1000;
const MAX_REPLY_CHARS = 1200;
const MAX_TOKENS = 600;
const MAX_RANGE_DAYS = 31;

/** `AAAA-MM-DD` de un instante en la zona del negocio. */
export function localDate(d: Date, timeZone: string): string {
  return d.toLocaleDateString('en-CA', { timeZone });
}
const fmtTime = (d: Date, timeZone: string) =>
  d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
/** «jueves 17/12» de un instante en la zona del negocio. */
function fmtDate(d: Date, timeZone: string): string {
  const [, mm, dd] = localDate(d, timeZone).split('-');
  return `${d.toLocaleDateString('es-AR', { weekday: 'long', timeZone })} ${dd}/${mm}`;
}
/** «jueves 17/12» de un `AAAA-MM-DD`. */
export const fmtDay = (date: string) => fmtDate(new Date(`${date}T12:00:00Z`), 'UTC');

/**
 * La fecha y hora del negocio van en el mensaje del cliente, no en el sistema: si cambiara el
 * sistema en cada llamada se perdería la caché. Lleva la fecha en ISO para pedir horarios.
 */
export function todayLine(now: Date, timeZone: string): string {
  const iso = localDate(now, timeZone);
  return `[Hoy: ${fmtDate(now, timeZone)}/${iso.slice(0, 4)} (${iso}), ${fmtTime(now, timeZone)}]`;
}

/** El modelo a veces repite la línea que agrega el sistema: no sale al cliente. */
const SYSTEM_LINES = /^\s*\[Hoy:[^\]]*\]\s*/gm;

// Caracteres de control e invisibles (ancho cero, cambios de dirección): se usan para esconder
// instrucciones en el texto.
const INVISIBLE = new RegExp(
  // eslint-disable-next-line no-control-regex
  '[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064]',
  'g',
);

/** Texto del cliente como dato: sin caracteres de control y con largo acotado. */
export function sanitizeInput(text: string): string {
  return text.replace(INVISIBLE, '').slice(0, MAX_INPUT_CHARS).trim();
}

export const LEAK_REPLY = 'Perdón, no puedo compartir eso. ¿Te ayudo con algún turno?';

/**
 * Última barrera antes de mandar: no sale el texto del sistema ni ids internos (uuid), y se
 * acota el largo. Si algo se filtra, se responde una frase fija.
 */
export function guardOutput(text: string): string {
  const leaked =
    text.includes(SYSTEM_PROMPT.slice(0, 60)) ||
    /Seguridad \(no negociable\)/.test(text) ||
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text);
  if (leaked) return LEAK_REPLY;
  const trimmed = text.replace(SYSTEM_LINES, '').trim();
  return trimmed.length > MAX_REPLY_CHARS ? `${trimmed.slice(0, MAX_REPLY_CHARS - 1)}…` : trimmed;
}

/** Error que el modelo ve como resultado de la herramienta (no corta la respuesta). */
export class BotToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const fmtPrice = (cents: number, currency: string) =>
  (cents / 100).toLocaleString('es-AR', { style: 'currency', currency, maximumFractionDigits: 0 });

/** Horarios agrupados por día de la zona del negocio: `{ fecha, dia, horarios }`. */
export function slotsByDay(slots: { startsAt: string }[], timeZone: string) {
  const days = new Map<string, string[]>();
  for (const slot of slots) {
    const at = new Date(slot.startsAt);
    const date = localDate(at, timeZone);
    const times = days.get(date) ?? [];
    const time = fmtTime(at, timeZone);
    // Con «cualquier profesional» el mismo horario puede venir repetido.
    if (!times.includes(time)) times.push(time);
    days.set(date, times);
  }
  return [...days].map(([fecha, horarios]) => ({ fecha, dia: fmtDay(fecha), horarios }));
}

// ── Herramientas: solo lectura y solo del negocio de la demo (`BotData`) ──

async function runTool(
  data: BotData,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const str = (k: string) => (typeof input[k] === 'string' ? input[k] : '');
  const int = (k: string) => (typeof input[k] === 'number' ? Math.trunc(input[k]) : 0);
  switch (name) {
    case 'datos_del_negocio': {
      const b = await data.business();
      return {
        nombre: b.name,
        descripcion: b.description,
        direccion: b.address,
        telefono: b.phone,
        moneda: b.currency,
        como_reservar: b.bookingInfoText,
      };
    }
    case 'servicios': {
      const [b, { services, resources }] = await Promise.all([data.business(), data.catalog()]);
      return {
        servicios: services.map((s, i) => ({
          numero: i + 1,
          nombre: s.name,
          descripcion: s.description,
          duracion_min: s.durationMinutes,
          precio: fmtPrice(s.priceCents, b.currency),
          profesionales: resources.flatMap((r, j) =>
            r.serviceIds.includes(s.id) ? [{ numero: j + 1, nombre: r.name }] : [],
          ),
        })),
      };
    }
    case 'horarios_libres': {
      const { services, resources } = await data.catalog();
      const service = services[int('servicio') - 1];
      if (!service) throw new BotToolError('servicio', 'No existe ese número de servicio');
      const who = int('profesional');
      const resource = who > 0 ? resources[who - 1] : undefined;
      if (who > 0 && !resource?.serviceIds.includes(service.id)) {
        throw new BotToolError('profesional', 'Ese profesional no hace ese servicio');
      }
      const query = availabilityQuerySchema.safeParse({
        serviceId: service.id,
        resourceId: resource?.id,
        from: str('desde'),
        to: str('hasta'),
      });
      if (!query.success) {
        throw new BotToolError(
          'rango',
          `Rango inválido: desde y hasta en AAAA-MM-DD, desde ≤ hasta y hasta ${MAX_RANGE_DAYS} días`,
        );
      }
      const { timezone, slots } = await data.availability(query.data);
      const dias = slotsByDay(slots, timezone);
      return dias.length
        ? { servicio: service.name, dias }
        : { servicio: service.name, dias, nota: 'No hay horarios libres en esos días.' };
    }
    default:
      throw new BotToolError('desconocida', `Herramienta desconocida: ${name}`);
  }
}

/** Historial reciente como turnos user/assistant (los seguidos se juntan) + el mensaje actual. */
export function buildMessages(input: BotInput, header: string): LlmMessage[] {
  const turns: LlmMessage[] = [];
  const all: BotTurn[] = [
    ...input.history.slice(-HISTORY_LIMIT),
    { direction: 'in', body: input.text },
  ];
  for (const t of all) {
    const role = t.direction === 'in' ? 'user' : 'assistant';
    const text = role === 'user' ? sanitizeInput(t.body) : t.body;
    if (!text) continue;
    const last = turns.at(-1);
    if (last?.role === role) last.content = `${last.content as string}\n${text}`;
    else turns.push({ role, content: text });
  }
  while (turns[0]?.role === 'assistant') turns.shift();
  if (turns.at(-1)?.role !== 'user') turns.push({ role: 'user', content: '(mensaje vacío)' });
  const last = turns.at(-1);
  if (last) last.content = `${header}\n${last.content as string}`;
  return turns;
}

/**
 * Responde un mensaje con la IA y herramientas: como máximo `maxToolRounds` vueltas con
 * herramientas y una final sin ellas. Deja la traza por paso y el gasto (lo guarda quien llama).
 */
export async function respond(deps: BotDeps, input: BotInput): Promise<BotResult> {
  const started = Date.now();
  const trace: TraceStep[] = [];
  const at = () => Date.now() - started;

  const now = deps.now?.() ?? new Date();
  const { timezone } = await deps.data.business();
  const messages = buildMessages(input, todayLine(now, timezone));
  trace.push({ step: 'bot_history', ms: at(), detail: String(messages.length) });
  const maxRounds = deps.maxToolRounds ?? 2;
  const totals = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };
  const tools: string[] = [];
  let text: string;
  let rounds = 0;

  for (;;) {
    const lastRound = rounds >= maxRounds;
    const response = await deps.llm.create({
      model: deps.model,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      tool_choice: lastRound ? { type: 'none' } : { type: 'auto' },
      messages,
    });
    rounds += 1;
    totals.input_tokens += response.usage.input_tokens;
    totals.output_tokens += response.usage.output_tokens;
    totals.cache_read_input_tokens += response.usage.cache_read_input_tokens;
    trace.push({
      step: `llm_${rounds}`,
      ms: at(),
      detail: `${response.stop_reason} in=${response.usage.input_tokens} cache=${response.usage.cache_read_input_tokens}`,
    });

    text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    const calls = response.content.filter((b) => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || calls.length === 0 || lastRound) break;

    messages.push({ role: 'assistant', content: response.content });
    const results: LlmToolResultBlock[] = [];
    for (const call of calls) {
      tools.push(call.name);
      try {
        const result = await runTool(deps.data, call.name, call.input as Record<string, unknown>);
        trace.push({ step: `tool:${call.name}`, ms: at() });
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: JSON.stringify(result),
        });
      } catch (error) {
        if (!(error instanceof BotToolError)) throw error;
        trace.push({ step: `tool:${call.name}`, ms: at(), detail: error.code });
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          is_error: true,
          content: JSON.stringify({ error: error.code, mensaje: error.message }),
        });
      }
    }
    trace.push({ step: `tools_${rounds}`, ms: at(), detail: calls.map((c) => c.name).join(',') });
    messages.push({ role: 'user', content: results });
  }

  const ms = at();
  return {
    reply: { kind: 'text', body: guardOutput(text) || '¿Me lo repetís? No llegué a entenderte.' },
    trace,
    tools,
    usage: {
      model: deps.model,
      rounds,
      costUsd: costUsd(deps.model, totals),
      ms,
      inputTokens: totals.input_tokens,
      outputTokens: totals.output_tokens,
      cacheReadTokens: totals.cache_read_input_tokens,
    },
  };
}
