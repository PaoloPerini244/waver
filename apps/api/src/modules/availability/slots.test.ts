import { describe, expect, it } from 'vitest';
import {
  computeSlots,
  formatInZone,
  nearestSlots,
  zonedToUtc,
  type BookingRules,
  type ResourceCalendar,
  type ServiceTiming,
} from './slots.ts';

const tz = 'America/Argentina/Buenos_Aires';
const rules: BookingRules = {
  timezone: tz,
  minNoticeMinutes: 60,
  maxAdvanceDays: 30,
  slotIntervalMinutes: 30,
};
const corte: ServiceTiming = { durationMinutes: 30, bufferBeforeMinutes: 0, bufferAfterMinutes: 0 };
// Lunes 7 de diciembre de 2026 (weekday 1); "ahora" es el domingo anterior a las 10:00 locales.
const monday = '2026-12-07';
const now = Date.parse('2026-12-06T10:00:00-03:00');
const at = (local: string) => Date.parse(`${local}-03:00`);
const iso = (slots: { startsAt: number }[]) => slots.map((s) => formatInZone(s.startsAt, tz));

function resource(overrides: Partial<ResourceCalendar> = {}): ResourceCalendar {
  return {
    resourceId: 'r1',
    weekly: [{ weekday: 1, startTime: '09:00', endTime: '11:00' }],
    busy: [],
    ...overrides,
  };
}

describe('zonas horarias', () => {
  it('pasa la hora local del negocio a UTC y la vuelve a mostrar con su zona', () => {
    const ms = zonedToUtc(monday, 9 * 60, tz);
    expect(new Date(ms).toISOString()).toBe('2026-12-07T12:00:00.000Z');
    expect(formatInZone(ms, tz)).toBe('2026-12-07T09:00:00-03:00');
  });

  it('respeta el cambio de horario de verano (Madrid, 29 de marzo de 2026)', () => {
    const ms = zonedToUtc('2026-03-29', 10 * 60, 'Europe/Madrid');
    expect(formatInZone(ms, 'Europe/Madrid')).toBe('2026-03-29T10:00:00+02:00');
  });
});

describe('horarios libres', () => {
  it('arma los horarios del tramo alineados al intervalo', () => {
    const slots = computeSlots({
      rules,
      service: corte,
      resources: [resource()],
      from: monday,
      to: monday,
      now,
    });
    expect(iso(slots)).toEqual([
      '2026-12-07T09:00:00-03:00',
      '2026-12-07T09:30:00-03:00',
      '2026-12-07T10:00:00-03:00',
      '2026-12-07T10:30:00-03:00',
    ]);
  });

  it('el turno tiene que entrar entero en el tramo', () => {
    const largo = { ...corte, durationMinutes: 90 };
    const slots = computeSlots({
      rules,
      service: largo,
      resources: [resource()],
      from: monday,
      to: monday,
      now,
    });
    expect(iso(slots)).toEqual(['2026-12-07T09:00:00-03:00', '2026-12-07T09:30:00-03:00']);
  });

  it('saltea lo ocupado contando la preparación antes y después', () => {
    const conPreparacion = { durationMinutes: 30, bufferBeforeMinutes: 15, bufferAfterMinutes: 15 };
    const busy = [{ start: at('2026-12-07T10:00:00'), end: at('2026-12-07T10:30:00') }];
    const slots = computeSlots({
      rules,
      service: conPreparacion,
      resources: [resource({ busy })],
      from: monday,
      to: monday,
      now,
    });
    // 09:30 bloquea hasta 10:15 y 10:30 desde 10:15: los dos tocan el turno de las 10.
    expect(iso(slots)).toEqual(['2026-12-07T09:00:00-03:00']);
  });

  it('respeta la antelación mínima y la ventana máxima', () => {
    const justBefore = at('2026-12-07T09:15:00');
    const slots = computeSlots({
      rules,
      service: corte,
      resources: [resource()],
      from: monday,
      to: monday,
      now: justBefore,
    });
    // Con 60 minutos de antelación, lo primero es 10:30.
    expect(iso(slots)).toEqual(['2026-12-07T10:30:00-03:00']);

    const lejos = computeSlots({
      rules: { ...rules, maxAdvanceDays: 0 },
      service: corte,
      resources: [resource()],
      from: monday,
      to: monday,
      now,
    });
    expect(lejos).toEqual([]);
  });

  it('agrupa por inicio los recursos libres y respeta el día de la semana', () => {
    const otro = resource({
      resourceId: 'r2',
      weekly: [{ weekday: 1, startTime: '10:00', endTime: '10:30' }],
    });
    const slots = computeSlots({
      rules,
      service: corte,
      resources: [resource(), otro],
      from: monday,
      to: '2026-12-08',
      now,
    });
    expect(
      slots.find((s) => formatInZone(s.startsAt, tz) === '2026-12-07T10:00:00-03:00')?.resourceIds,
    ).toEqual(['r1', 'r2']);
    expect(slots.every((s) => formatInZone(s.startsAt, tz).startsWith(monday))).toBe(true);
  });

  it('ofrece los horarios libres más cercanos', () => {
    const slots = computeSlots({
      rules,
      service: corte,
      resources: [resource()],
      from: monday,
      to: monday,
      now,
    });
    expect(iso(nearestSlots(slots, at('2026-12-07T09:30:00'), 2))).toEqual([
      '2026-12-07T09:00:00-03:00',
      '2026-12-07T09:30:00-03:00',
    ]);
  });
});
