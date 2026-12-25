import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../http/errors.ts';
import { reportErrors } from './report-errors.ts';

const req = (url: string, method = 'GET') => ({ originalUrl: url, method }) as Request;

function setup() {
  const record = vi.fn(() => Promise.resolve());
  let clock = 0;
  const handler = reportErrors({ record }, () => clock);
  const run = (err: unknown, url = '/api/v1/x?token=secreto') => {
    const next = vi.fn();
    handler(err, req(url), {} as Response, next);
    expect(next).toHaveBeenCalledWith(err);
  };
  return { record, run, tick: (ms: number) => (clock += ms) };
}

describe('reportErrors', () => {
  it('guarda los errores no controlados con la ruta sin la query', () => {
    const { record, run } = setup();
    run(new Error('boom'));
    expect(record).toHaveBeenCalledWith('api.error', {
      data: { method: 'GET', path: '/api/v1/x' },
    });
  });

  it('guarda los bloqueos por intentos', () => {
    const { record, run } = setup();
    run(new AppError(429, 'RATE_LIMITED', 'x'), '/api/v1/auth/login');
    expect(record).toHaveBeenCalledWith('rate.limited', expect.anything());
  });

  it('no guarda los errores del pedido (4xx, validación)', () => {
    const { record, run } = setup();
    run(new AppError(404, 'NOT_FOUND', 'x'));
    run(z.string().safeParse(1).error);
    run(Object.assign(new Error('json'), { status: 400 }));
    expect(record).not.toHaveBeenCalled();
  });

  it('como mucho uno por ruta y minuto', () => {
    const { record, run, tick } = setup();
    run(new Error('a'));
    run(new Error('b'));
    expect(record).toHaveBeenCalledTimes(1);
    tick(60_000);
    run(new Error('c'));
    expect(record).toHaveBeenCalledTimes(2);
  });
});
