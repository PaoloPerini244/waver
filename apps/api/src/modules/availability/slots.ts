/**
 * Cálculo de horarios libres, sin base ni reloj propio (el `now` llega de afuera), para
 * probarlo con unitarios. Las horas del horario semanal están en la zona del negocio; todo
 * lo demás va en milisegundos UTC. Ver 🗄️ Base de datos › Reglas que se validan al reservar.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface Interval {
  start: number;
  end: number;
}

export interface BookingRules {
  timezone: string;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  slotIntervalMinutes: number;
}

export interface ServiceTiming {
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
}

export interface ResourceCalendar {
  resourceId: string;
  /** Tramos semanales (`weekday` 0 = domingo), `HH:MM` en la zona del negocio. */
  weekly: { weekday: number; startTime: string; endTime: string }[];
  /** Lo que ya está ocupado: bloqueos y rangos bloqueados de otros turnos. */
  busy: Interval[];
}

export interface ComputedSlot {
  startsAt: number;
  endsAt: number;
  resourceIds: string[];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timezone: string) {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** Fecha y hora de pared en la zona: `{ year, month, day, hour, minute, second }`. */
function wallClock(ms: number, timezone: string) {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timezone).formatToParts(ms)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return parts as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
}

/** Diferencia de la zona con UTC en ese instante, en milisegundos (−03:00 → −3 h). */
export function offsetAt(ms: number, timezone: string): number {
  const w = wallClock(ms, timezone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Instante UTC de `date` (`YYYY-MM-DD`) a los `minutes` minutos de la medianoche local. */
export function zonedToUtc(date: string, minutes: number, timezone: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d) + minutes * MINUTE;
  const first = guess - offsetAt(guess, timezone);
  // Cerca de un cambio de horario el primer cálculo puede caer del otro lado: se corrige una vez.
  const second = guess - offsetAt(first, timezone);
  return second;
}

/** `YYYY-MM-DD` de ese instante en la zona. */
export function localDate(ms: number, timezone: string): string {
  const w = wallClock(ms, timezone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** ISO 8601 con la zona del negocio: `2026-12-05T14:30:00-03:00`. */
export function formatInZone(ms: number, timezone: string): string {
  const w = wallClock(ms, timezone);
  const offset = Math.round(offsetAt(ms, timezone) / MINUTE);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return (
    `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

function pad(n: number) {
  return String(n).padStart(2, '0');
}

function minutesOf(time: string) {
  const [h, m] = time.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

function addDays(date: string, days: number) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY).toISOString().slice(0, 10);
}

function weekdayOf(date: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

/** Rango que ocupa un turno: el turno más la preparación antes y después. */
export function blockedRange(startsAt: number, service: ServiceTiming): Interval {
  return {
    start: startsAt - service.bufferBeforeMinutes * MINUTE,
    end: startsAt + (service.durationMinutes + service.bufferAfterMinutes) * MINUTE,
  };
}

/** ¿Respeta la antelación mínima y la ventana máxima? */
export function insideBookingWindow(startsAt: number, rules: BookingRules, now: number) {
  return (
    startsAt >= now + rules.minNoticeMinutes * MINUTE &&
    startsAt <= now + rules.maxAdvanceDays * DAY
  );
}

/**
 * Horarios libres entre `from` y `to` (fechas locales, inclusive), agrupados por inicio.
 * Un horario sirve si: el turno entra en un tramo del recurso, empieza alineado al intervalo
 * (contado desde la medianoche local), su rango bloqueado no toca nada ocupado y, salvo
 * `ignoreWindow`, respeta la antelación y la ventana.
 */
export function computeSlots({
  rules,
  service,
  resources,
  from,
  to,
  now,
  ignoreWindow = false,
}: {
  rules: BookingRules;
  service: ServiceTiming;
  resources: ResourceCalendar[];
  from: string;
  to: string;
  now: number;
  ignoreWindow?: boolean;
}): ComputedSlot[] {
  const byStart = new Map<number, ComputedSlot>();
  const interval = Math.max(rules.slotIntervalMinutes, 1);
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const weekday = weekdayOf(date);
    for (const resource of resources) {
      for (const tramo of resource.weekly) {
        if (tramo.weekday !== weekday) continue;
        const open = minutesOf(tramo.startTime);
        const close = minutesOf(tramo.endTime);
        const first = Math.ceil(open / interval) * interval;
        for (let m = first; m + service.durationMinutes <= close; m += interval) {
          const startsAt = zonedToUtc(date, m, rules.timezone);
          if (!ignoreWindow && !insideBookingWindow(startsAt, rules, now)) continue;
          const blocked = blockedRange(startsAt, service);
          if (resource.busy.some((busy) => overlaps(busy, blocked))) continue;
          const slot = byStart.get(startsAt);
          if (slot) slot.resourceIds.push(resource.resourceId);
          else {
            byStart.set(startsAt, {
              startsAt,
              endsAt: startsAt + service.durationMinutes * MINUTE,
              resourceIds: [resource.resourceId],
            });
          }
        }
      }
    }
  }
  return [...byStart.values()].sort((a, b) => a.startsAt - b.startsAt);
}

/** Los `count` horarios libres más cercanos a `target` (para ofrecerlos con un 409). */
export function nearestSlots(slots: ComputedSlot[], target: number, count = 3): ComputedSlot[] {
  return [...slots]
    .sort((a, b) => Math.abs(a.startsAt - target) - Math.abs(b.startsAt - target))
    .slice(0, count)
    .sort((a, b) => a.startsAt - b.startsAt);
}

export { addDays as addLocalDays };
