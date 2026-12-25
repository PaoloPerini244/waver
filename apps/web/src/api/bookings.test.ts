import type { AgendaBooking } from '@waver/shared';
import { expect, it } from 'vitest';
import { mergeAgenda } from './bookings.ts';

const booking = (id: string, startsAt: string) => ({ id, startsAt }) as AgendaBooking;

it('mergeAgenda reemplaza por id y ordena por horario', () => {
  const merged = mergeAgenda(
    [booking('a', '2026-12-24T09:00:00-03:00'), booking('b', '2026-12-24T10:00:00-03:00')],
    [booking('a', '2026-12-24T11:00:00-03:00'), booking('c', '2026-12-24T08:00:00-03:00')],
  );
  expect(merged.map((b) => b.id)).toEqual(['c', 'b', 'a']);
});
