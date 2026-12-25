import dayjs from 'dayjs';
import { expect, it } from 'vitest';
import { fromBusinessTime, toBusinessTime } from './timezones.ts';

it('muestra y guarda los bloqueos en la hora del negocio, no en la del navegador', () => {
  const iso = '2026-12-24T12:00:00.000Z';
  expect(toBusinessTime(iso, 'America/Argentina/Buenos_Aires').format('HH:mm')).toBe('09:00');
  expect(toBusinessTime(iso, 'Europe/Madrid').format('HH:mm')).toBe('13:00');
  expect(fromBusinessTime(dayjs('2026-12-24T13:00'), 'Europe/Madrid')).toBe(iso);
  // Con horario de verano.
  expect(fromBusinessTime(dayjs('2026-07-01T14:00'), 'Europe/Madrid')).toBe(
    '2026-07-01T12:00:00.000Z',
  );
});
