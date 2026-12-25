import { describe, expect, it } from 'vitest';
import { bookingIcs } from './ics.ts';
import { nextStatus } from './transitions.ts';

describe('estados del turno', () => {
  it('permite solo las transiciones del diagrama', () => {
    expect(nextStatus('pending_payment', 'approve_payment')).toBe('confirmed');
    expect(nextStatus('confirmed', 'cancel')).toBe('cancelled');
    expect(nextStatus('completed', 'no_show')).toBe('no_show');
    expect(() => nextStatus('cancelled', 'cancel')).toThrow(/ya no admite/);
    expect(() => nextStatus('expired', 'approve_payment')).toThrow(/ya no admite/);
    expect(() => nextStatus('pending_payment', 'complete')).toThrow(/ya no admite/);
  });
});

describe('archivo de calendario', () => {
  it('arma un evento en UTC con los textos escapados', () => {
    const ics = bookingIcs({
      id: '0190a4d2-0000-7000-8000-000000000001',
      startsAt: new Date('2026-12-07T12:00:00Z'),
      endsAt: new Date('2026-12-07T12:30:00Z'),
      summary: 'Corte; con barba, en Peluquería',
      location: null,
      description: 'Turno con Ana',
      now: new Date('2026-12-01T00:00:00Z'),
    });
    expect(ics).toContain('DTSTART:20261207T120000Z');
    expect(ics).toContain('DTEND:20261207T123000Z');
    expect(ics).toContain('SUMMARY:Corte\\; con barba\\, en Peluquería');
    expect(ics.split('\r\n').at(-2)).toBe('END:VCALENDAR');
  });
});
