import { describe, expect, it } from 'vitest';
import { EVAL_CASES, evalDays, evalMinutes, fill } from './eval-cases.ts';

describe('set de evaluación', () => {
  it('unas 30 conversaciones con nombres distintos', () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(EVAL_CASES.map((c) => c.name)).size).toBe(EVAL_CASES.length);
  });

  it('los días de la corrida son hábiles, distintos y dentro de los 7 días del panel', () => {
    const now = new Date('2026-12-17T15:00:00Z');
    for (let seed = 0; seed < 30; seed += 1) {
      const [a, b] = evalDays(now, seed);
      expect(a.getUTCDay()).not.toBe(0);
      expect(b.getUTCDay()).not.toBe(0);
      expect(b.getTime()).toBeGreaterThan(a.getTime());
      expect(a.getTime()).toBeGreaterThan(now.getTime());
      expect(b.getTime() - now.getTime()).toBeLessThan(7 * 86_400_000);
    }
  });

  it('completa días y mail sin confundir {dia} con {dia2}', () => {
    expect(
      fill('{dia} o {dia2}, {mail}', {
        dia: 'el lunes 28/12',
        dia2: 'el martes 29/12',
        mail: 'x@y.z',
      }),
    ).toBe('el lunes 28/12 o el martes 29/12, x@y.z');
  });

  it('los minutos de la corrida van en las horas pedidas, no en las que ya los tienen', () => {
    const vars = { dia: 'el lunes 28/12', dia2: '', mail: '', min: '15' };
    expect(fill('corte {dia} a las 9 o a las 17, no a las 10:30', vars)).toBe(
      'corte el lunes 28/12 a las 9:15 o a las 17:15, no a las 10:30',
    );
    expect(new Set(Array.from({ length: 12 }, (_, s) => evalMinutes(s)))).toEqual(
      new Set(['00', '15', '30']),
    );
  });
});
