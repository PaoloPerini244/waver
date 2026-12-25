import {
  availabilityQuerySchema,
  bookingCustomerSchema,
  type Booking,
  type CreatedBooking,
} from '@waver/shared';
import { AppError } from '../../http/errors.ts';
import { chunkText, searchChunks } from './knowledge.ts';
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
    /** Información para el chat: la lee `buscar_info_del_negocio`, nunca va entera al prompt. */
    infoText: string | null;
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
  }): Promise<{ timezone: string; slots: { startsAt: string; resourceIds: string[] }[] }>;
  /** Campos personalizados activos que pide la reserva pública. */
  customFields(): Promise<
    { id: string; label: string; type: string; options: string[] | null; required: boolean }[]
  >;
  /** Reserva como la página pública (`bookings.create`), idempotente por la clave. */
  book(
    input: {
      serviceId: string;
      resourceId: string;
      startsAt: string;
      customer: BotCustomer['customer'];
      customAnswers: Record<string, string | number>;
    },
    idempotencyKey: string,
  ): Promise<CreatedBooking & { replayed: boolean }>;
  /** Turnos de esta conversación (por el id que guarda la sesión, nunca el modelo). */
  booking(id: string): Promise<Booking>;
  /** Cancela como el enlace del mail (`cancelByToken`): mismo aviso y «cancelado tarde». */
  cancel(id: string): Promise<Booking>;
  /** Cambia como el cliente: ventana de reserva, plazo para cancelar y doble turno. */
  reschedule(id: string, to: { startsAt: string; resourceId: string }): Promise<Booking>;
}

/** Lo que guarda `guardar_mis_datos`: lo mismo que pide la reserva pública. */
export interface BotCustomer {
  customer: { name: string; email: string; phone: string };
  customAnswers: Record<string, string | number>;
}

export interface BotProposal {
  serviceId: string;
  resourceId: string;
  startsAt: string;
  bookingId: string | null;
  /** Cambio propuesto con `cambiar_turno`, hasta el botón «Sí, cambiar». */
  change: { startsAt: string; resourceId: string } | null;
}

/**
 * Estado de la conversación del lado del servidor: los datos del cliente y los turnos propuestos
 * (numerados). Los ids y el turno reservado nunca llegan al modelo.
 */
export interface BotSession {
  id: string;
  customer(): Promise<BotCustomer | null>;
  saveCustomer(customer: BotCustomer): Promise<void>;
  /** Guarda la propuesta y devuelve su número en la conversación. */
  propose(proposal: Omit<BotProposal, 'bookingId' | 'change'>): Promise<number>;
  proposal(n: number): Promise<BotProposal | null>;
  markBooked(n: number, bookingId: string): Promise<void>;
  /** Los turnos reservados en esta conversación, por número. */
  booked(): Promise<{ n: number; bookingId: string }[]>;
  proposeChange(n: number, change: { startsAt: string; resourceId: string }): Promise<void>;
  markChanged(n: number, to: { startsAt: string; resourceId: string }): Promise<void>;
  markCancelled(n: number): Promise<void>;
}

export interface BotDeps {
  llm: LlmClient;
  model: string;
  data: BotData;
  session: BotSession;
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
  /** Botón tocado (`reservar:<n>`, `cancelar:<n>`, `cambiar:<n>`, `mantener:<n>` o `no`). */
  choice?: string | undefined;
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

export const DATA_REPLY =
  'Para reservarte el turno pasame tu nombre, mail y teléfono en un solo mensaje.';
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

/** El modelo a veces repite las líneas que agrega el sistema: no salen al cliente. */
const SYSTEM_LINES = /^\s*\[(?:Hoy|Negocio|Servicios):[^\]]*\]\s*/gm;

/** Los datos del negocio van entre corchetes: sin corchetes ni saltos adentro. */
const flat = (text: string | null) => (text ?? '').replace(/[[\]\n\r]+/g, ' ').trim();

/**
 * Datos del negocio y servicios numerados para el encabezado del mensaje: con esto el modelo
 * contesta precios y dirección y busca horarios sin pedir antes `servicios` (una vuelta menos
 * a Gemini por mensaje). Va en el mensaje y no en el sistema, para no romper la caché.
 */
export function businessLines(
  b: Awaited<ReturnType<BotData['business']>>,
  { services, resources }: Awaited<ReturnType<BotData['catalog']>>,
): string {
  const business = [
    flat(b.name),
    b.address && `dirección ${flat(b.address)}`,
    b.phone && `teléfono ${flat(b.phone)}`,
    b.description && flat(b.description),
    b.bookingInfoText && `cómo reservar: ${flat(b.bookingInfoText)}`,
  ].filter(Boolean);
  const list = services.map((s, i) => {
    const pros = resources.flatMap((r, j) =>
      r.serviceIds.includes(s.id) ? [`${j + 1} ${flat(r.name)}`] : [],
    );
    return `${i + 1} ${flat(s.name)}, ${s.durationMinutes} min, ${fmtPrice(s.priceCents, b.currency)}${pros.length ? `, profesionales ${pros.join(' y ')}` : ''}${s.description ? ` (${flat(s.description)})` : ''}`;
  });
  return `[Negocio: ${business.join('; ')}]\n[Servicios: ${list.join('; ')}]`;
}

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

const STATUS_TEXT: Record<Booking['status'], string> = {
  CONFIRMED: 'confirmado',
  PENDING_PAYMENT: 'falta pagar la seña',
  CANCELLED: 'cancelado',
  EXPIRED: 'venció la seña',
  COMPLETED: 'atendido',
  NO_SHOW: 'no vino',
};
const ACTIVE: Booking['status'][] = ['CONFIRMED', 'PENDING_PAYMENT'];

/** Un turno reservado en esta conversación y todavía activo (si no, error para el modelo). */
async function myBooking({ data, session }: ToolContext, n: number) {
  const proposal = n > 0 ? await session.proposal(n) : null;
  if (!proposal?.bookingId) {
    throw new BotToolError(
      'turno',
      'Ese número no es un turno reservado en esta conversación: usá mis_turnos. Los otros se manejan con el enlace del mail.',
    );
  }
  const [booking, { timezone }] = await Promise.all([
    data.booking(proposal.bookingId),
    data.business(),
  ]);
  if (!ACTIVE.includes(booking.status)) {
    throw new BotToolError('estado', `Ese turno ya está ${STATUS_TEXT[booking.status]}`);
  }
  return { n, booking, timezone };
}

// ── Herramientas: solo del negocio de la demo (`BotData`) y de esta conversación (`BotSession`) ──

interface ToolContext {
  data: BotData;
  session: BotSession;
  /** Lo deja proponer_turno: la respuesta pasa a ser el resumen con botones. */
  confirmation?: BotReply;
  /** Lo que escribió el cliente en la conversación (en minúsculas), para no guardar datos inventados. */
  said?: string;
}

const digits = (text: string) => text.replace(/\D/g, '');

/**
 * El mail y el teléfono tienen que salir de lo que escribió el cliente, no del modelo (del
 * teléfono alcanzan los últimos 8 dígitos: el cliente no escribe el +54).
 */
function assertSaid(said: string, { email, phone }: BotCustomer['customer']) {
  const missing = [
    !said.includes(email.toLowerCase()) && 'mail',
    !digits(said).includes(digits(phone).slice(-8)) && 'teléfono',
  ].filter(Boolean);
  if (missing.length) {
    throw new BotToolError(
      'datos_no_dados',
      `El cliente no escribió su ${missing.join(' ni su ')}: pedíselo, no lo completes vos`,
    );
  }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Valida los datos como la reserva pública: nombre, mail, teléfono y campos obligatorios. */
async function customerFrom(data: BotData, input: Record<string, unknown>): Promise<BotCustomer> {
  const parsed = bookingCustomerSchema.safeParse({
    name: input.nombre,
    email: input.mail,
    phone: input.telefono,
  });
  const issues = parsed.success ? [] : parsed.error.issues.map((i) => i.message);
  const fields = await data.customFields();
  const given = new Map<number, unknown>();
  for (const r of Array.isArray(input.respuestas) ? input.respuestas : []) {
    const { campo, valor } = (r ?? {}) as { campo?: unknown; valor?: unknown };
    if (typeof campo === 'number') given.set(Math.trunc(campo), valor);
  }
  const customAnswers: Record<string, string | number> = {};
  fields.forEach((field, i) => {
    const raw = given.get(i + 1);
    const value = typeof raw === 'string' ? raw.trim().slice(0, 500) : raw;
    if (value === undefined || value === null || value === '') {
      if (field.required) issues.push(`Falta el dato ${i + 1} (${field.label})`);
      return;
    }
    if (field.type.toLowerCase() === 'number') {
      const n = Number(value);
      if (Number.isFinite(n)) customAnswers[field.id] = n;
      else issues.push(`El dato ${i + 1} (${field.label}) tiene que ser un número`);
    } else if (field.options?.length && !field.options.includes(String(value))) {
      issues.push(
        `El dato ${i + 1} (${field.label}) tiene que ser una de: ${field.options.join(', ')}`,
      );
    } else customAnswers[field.id] = String(value);
  });
  if (!parsed.success || issues.length) throw new BotToolError('datos', issues.join('. '));
  return { customer: parsed.data, customAnswers };
}

async function runTool(
  ctx: ToolContext,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { data, session } = ctx;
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
        datos_para_reservar: (await data.customFields()).map((f, i) => ({
          numero: i + 1,
          pregunta: f.label,
          tipo: f.type,
          opciones: f.options,
          obligatorio: f.required,
        })),
      };
    }
    case 'buscar_info_del_negocio': {
      const { infoText } = await data.business();
      const consulta = str('consulta').slice(0, 200);
      if (!consulta.trim()) throw new BotToolError('consulta', 'Falta qué buscar');
      const found = searchChunks(chunkText(infoText ?? ''), consulta);
      return found.length
        ? { fragmentos: found.map((c) => (c.title ? `${c.title}: ${c.text}` : c.text)) }
        : { fragmentos: [], nota: 'La información del negocio no dice nada sobre eso.' };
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
    case 'guardar_mis_datos': {
      const saved = await customerFrom(data, input);
      if (ctx.said !== undefined) assertSaid(ctx.said, saved.customer);
      await session.saveCustomer(saved);
      return { guardado: true, nombre: saved.customer.name, mail: saved.customer.email };
    }
    case 'proponer_turno': {
      const customer = await session.customer();
      if (!customer) {
        throw new BotToolError(
          'faltan_datos',
          'Antes de proponer el turno pedile nombre, mail y teléfono (y los datos obligatorios) y usá guardar_mis_datos',
        );
      }
      const [b, { services, resources }] = await Promise.all([data.business(), data.catalog()]);
      const service = services[int('servicio') - 1];
      if (!service) throw new BotToolError('servicio', 'No existe ese número de servicio');
      const who = int('profesional');
      const resource = who > 0 ? resources[who - 1] : undefined;
      if (who > 0 && !resource?.serviceIds.includes(service.id)) {
        throw new BotToolError('profesional', 'Ese profesional no hace ese servicio');
      }
      const date = str('dia');
      const time = str('hora');
      const query = availabilityQuerySchema.safeParse({
        serviceId: service.id,
        resourceId: resource?.id,
        from: date,
        to: date,
      });
      if (!query.success || !HHMM.test(time)) {
        throw new BotToolError('horario', 'dia en AAAA-MM-DD y hora en HH:MM');
      }
      const { timezone, slots } = await data.availability(query.data);
      const slot = slots.find((s) => {
        const at = new Date(s.startsAt);
        return localDate(at, timezone) === date && fmtTime(at, timezone) === time;
      });
      const resourceId = resource?.id ?? slot?.resourceIds[0];
      if (!slot || !resourceId) {
        throw new BotToolError(
          'ocupado',
          'Ese horario no está libre: buscá con horarios_libres y ofrecé otro',
        );
      }
      const n = await session.propose({
        serviceId: service.id,
        resourceId,
        startsAt: slot.startsAt,
      });
      const pro = resources.find((r) => r.id === resourceId)?.name;
      ctx.confirmation = {
        kind: 'buttons',
        body: [
          `Turno ${n}: *${service.name}* el ${fmtDate(new Date(slot.startsAt), timezone)} a las ${time}${pro ? ` con ${pro}` : ''} (${fmtPrice(service.priceCents, b.currency)}).`,
          `A nombre de ${customer.customer.name} (${customer.customer.email}).`,
          '¿Lo reservo?',
        ].join('\n'),
        buttons: [
          { id: `reservar:${n}`, title: 'Sí, reservar' },
          { id: 'no', title: 'No' },
        ],
      };
      return {
        propuesto: n,
        nota: 'El cliente confirma con el botón; no digas que está reservado.',
      };
    }
    case 'mis_turnos': {
      const [{ timezone }, booked] = await Promise.all([data.business(), session.booked()]);
      const turnos = await Promise.all(
        booked.map(async ({ n, bookingId }) => {
          const b = await data.booking(bookingId);
          const at = new Date(b.startsAt);
          return {
            turno: n,
            servicio: b.serviceName,
            profesional: b.resourceName,
            dia: fmtDate(at, timezone),
            hora: fmtTime(at, timezone),
            estado: STATUS_TEXT[b.status],
          };
        }),
      );
      return turnos.length
        ? { turnos }
        : {
            turnos,
            nota: 'No reservó turnos en esta conversación (los otros se manejan con el enlace del mail).',
          };
    }
    case 'cancelar_turno': {
      const { n, booking, timezone } = await myBooking(ctx, int('turno'));
      const at = new Date(booking.startsAt);
      ctx.confirmation = {
        kind: 'buttons',
        body: [
          `Turno ${n}: *${booking.serviceName}* el ${fmtDate(at, timezone)} a las ${fmtTime(at, timezone)} con ${booking.resourceName}.`,
          '¿Lo cancelo?',
        ].join('\n'),
        buttons: [
          { id: `cancelar:${n}`, title: 'Sí, cancelar' },
          { id: `mantener:${n}`, title: 'No, mantenerlo' },
        ],
      };
      return {
        propuesto: n,
        nota: 'El cliente confirma con el botón; no digas que está cancelado.',
      };
    }
    case 'cambiar_turno': {
      const { n, booking, timezone } = await myBooking(ctx, int('turno'));
      const date = str('dia');
      const time = str('hora');
      const query = availabilityQuerySchema.safeParse({
        serviceId: booking.serviceId,
        from: date,
        to: date,
      });
      if (!query.success || !HHMM.test(time)) {
        throw new BotToolError('horario', 'dia en AAAA-MM-DD y hora en HH:MM');
      }
      const { slots } = await data.availability(query.data);
      const slot = slots.find((s) => {
        const at = new Date(s.startsAt);
        return localDate(at, timezone) === date && fmtTime(at, timezone) === time;
      });
      // Con el mismo profesional si está libre; si no, con otro que haga el servicio.
      const resourceId = slot?.resourceIds.includes(booking.resourceId)
        ? booking.resourceId
        : slot?.resourceIds[0];
      if (!slot || !resourceId) {
        throw new BotToolError(
          'ocupado',
          'Ese horario no está libre: buscá con horarios_libres (mismo servicio) y ofrecé otro',
        );
      }
      await session.proposeChange(n, { startsAt: slot.startsAt, resourceId });
      const { resources } = await data.catalog();
      const pro = resources.find((r) => r.id === resourceId)?.name;
      const from = new Date(booking.startsAt);
      ctx.confirmation = {
        kind: 'buttons',
        body: [
          `Turno ${n}: *${booking.serviceName}* del ${fmtDate(from, timezone)} a las ${fmtTime(from, timezone)}`,
          `pasa al ${fmtDate(new Date(slot.startsAt), timezone)} a las ${time}${pro ? ` con ${pro}` : ''}.`,
          '¿Lo cambio?',
        ].join('\n'),
        buttons: [
          { id: `cambiar:${n}`, title: 'Sí, cambiar' },
          { id: `mantener:${n}`, title: 'No, mantenerlo' },
        ],
      };
      return {
        propuesto: n,
        nota: 'El cliente confirma con el botón; no digas que está cambiado.',
      };
    }
    default:
      throw new BotToolError('desconocida', `Herramienta desconocida: ${name}`);
  }
}

export const NO_REPLY = 'Dale, no reservo nada. ¿Buscamos otro horario?';
export const NOT_FOUND_REPLY =
  'No encuentro ese turno en esta conversación. ¿Lo buscamos de nuevo?';

/** Errores de reservar, cancelar o cambiar que se le explican al cliente (los 500 se propagan). */
function choiceError(error: unknown, timezone: string): BotReply {
  if (!(error instanceof AppError) || error.status >= 500) throw error;
  if (error.code === 'SLOT_TAKEN') {
    const { alternatives = [] } = (error.details ?? {}) as {
      alternatives?: { startsAt: string }[];
    };
    const dias = slotsByDay(alternatives, timezone);
    const options = dias.map((d) => `- ${d.dia}: ${d.horarios.join(', ')}`);
    return {
      kind: 'text',
      body: options.length
        ? [
            'Uh, ese horario se acaba de ocupar. Los más cercanos libres:',
            ...options,
            '¿Te sirve alguno?',
          ].join('\n')
        : 'Uh, ese horario se acaba de ocupar y no veo otros cerca. ¿Buscamos otro día?',
    };
  }
  return { kind: 'text', body: error.message };
}

/** Botones: los resuelve el backend sin llamar a la IA (reservar, cancelar y cambiar exigen el botón). */
export async function handleChoice(
  deps: Pick<BotDeps, 'data' | 'session'>,
  choice: string,
): Promise<BotReply | null> {
  if (choice === 'no') return { kind: 'text', body: NO_REPLY };
  const match = /^(reservar|cancelar|cambiar|mantener):(\d{1,3})$/.exec(choice);
  if (!match) return null;
  const action = match[1];
  const n = Number(match[2]);
  if (action === 'mantener') {
    return { kind: 'text', body: `Dale, el turno ${n} queda como está.` };
  }
  const { data, session } = deps;
  const [proposal, customer, { timezone }] = await Promise.all([
    session.proposal(n),
    session.customer(),
    data.business(),
  ]);
  const when = (iso: string) => {
    const at = new Date(iso);
    return `el ${fmtDate(at, timezone)} a las ${fmtTime(at, timezone)}`;
  };
  if (action === 'cancelar' || action === 'cambiar') {
    // Solo los turnos reservados en esta conversación: el id lo guarda la sesión.
    if (!proposal?.bookingId) return { kind: 'text', body: NOT_FOUND_REPLY };
    try {
      if (action === 'cancelar') {
        const booking = await data.cancel(proposal.bookingId);
        await session.markCancelled(n);
        const lines = [`Listo, cancelé el turno ${n} (${when(booking.startsAt)}).`];
        if (booking.cancelledLate) {
          lines.push('Quedó como cancelación con poca anticipación para el negocio.');
        }
        lines.push('Te llega el aviso por mail.');
        return { kind: 'text', body: lines.join('\n') };
      }
      const { change } = proposal;
      if (!change) {
        return { kind: 'text', body: '¿A qué día y hora lo querés pasar?' };
      }
      const booking = await data.reschedule(proposal.bookingId, change);
      await session.markChanged(n, change);
      return {
        kind: 'text',
        body: [
          `¡Listo! Pasé el turno ${n} al ${when(booking.startsAt).slice(3)} con ${booking.resourceName}.`,
          'Te mandamos un mail con el cambio.',
        ].join('\n'),
      };
    } catch (error) {
      return choiceError(error, timezone);
    }
  }
  if (!proposal || !customer) return { kind: 'text', body: NOT_FOUND_REPLY };
  try {
    // La clave sale de la sesión y del número: repetir el botón no duplica el turno.
    const { serviceId, resourceId, startsAt } = proposal;
    const { booking, payment, replayed } = await data.book(
      { serviceId, resourceId, startsAt, ...customer },
      `bot:${session.id}:${n}`,
    );
    await session.markBooked(n, booking.id);
    const lines = [
      replayed
        ? `El turno ${n} ya estaba reservado ${when(startsAt)}.`
        : `¡Listo! Reservé el turno ${n} ${when(startsAt)}.`,
      `Te mandamos un mail a ${customer.customer.email} con el enlace para verlo o cancelarlo.`,
    ];
    if (payment) lines.push('Para confirmarlo hay que pagar la seña: los datos están en el mail.');
    return { kind: 'text', body: lines.join('\n') };
  } catch (error) {
    return choiceError(error, timezone);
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
  const noUsage = (): BotUsage => ({
    model: deps.model,
    rounds: 0,
    costUsd: 0,
    ms: at(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
  });

  if (input.choice) {
    const reply = await handleChoice(deps, input.choice);
    if (reply) {
      trace.push({ step: 'bot_button', ms: at(), detail: input.choice.split(':')[0] ?? '' });
      return { reply, trace, tools: [], usage: noUsage() };
    }
  }

  const now = deps.now?.() ?? new Date();
  const [business, catalog] = await Promise.all([deps.data.business(), deps.data.catalog()]);
  const header = `${todayLine(now, business.timezone)}\n${businessLines(business, catalog)}`;
  const messages = buildMessages(input, header);
  trace.push({ step: 'bot_history', ms: at(), detail: String(messages.length) });
  // Tres: el modelo suele pedir las herramientas de a una (datos, horarios y propuesta).
  const maxRounds = deps.maxToolRounds ?? 3;
  const totals = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };
  const tools: string[] = [];
  let text: string;
  let rounds = 0;
  const said = [...input.history.filter((t) => t.direction === 'in'), { body: input.text }]
    .map((t) => sanitizeInput(t.body))
    .join('\n')
    .toLowerCase();
  const ctx: ToolContext = { data: deps.data, session: deps.session, said };
  let failedTool: string | null = null;
  let retried = false;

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
      .join('');
    const calls = response.content.filter((b) => b.type === 'tool_use');
    // Gemini a veces devuelve una vuelta vacía (sin texto ni herramientas): se reintenta una vez.
    if (!text.trim() && calls.length === 0 && !retried) {
      retried = true;
      continue;
    }
    if (response.stop_reason !== 'tool_use' || calls.length === 0 || lastRound) break;

    messages.push({ role: 'assistant', content: response.content });
    const results: LlmToolResultBlock[] = [];
    for (const call of calls) {
      tools.push(call.name);
      try {
        const result = await runTool(ctx, call.name, call.input as Record<string, unknown>);
        trace.push({ step: `tool:${call.name}`, ms: at() });
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: JSON.stringify(result),
        });
      } catch (error) {
        if (!(error instanceof BotToolError)) throw error;
        failedTool = call.name;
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
    // Con la propuesta armada no hace falta otra vuelta: sale el resumen con botones.
    if (ctx.confirmation) break;
  }

  const ms = at();
  return {
    reply: ctx.confirmation ?? {
      kind: 'text',
      // La vuelta final a veces sale vacía después de un error de herramienta.
      body:
        guardOutput(text) ||
        (failedTool === 'guardar_mis_datos'
          ? DATA_REPLY
          : '¿Me lo repetís? No llegué a entenderte.'),
    },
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
