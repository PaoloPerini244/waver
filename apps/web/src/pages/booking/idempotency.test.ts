import { expect, it } from 'vitest';
import { attemptKey } from './idempotency.ts';

it('repite la clave si el pedido es el mismo y la cambia si cambió algo', () => {
  const first = attemptKey(null, { startsAt: '10:00' });
  expect(attemptKey(first, { startsAt: '10:00' }).key).toBe(first.key);
  expect(attemptKey(first, { startsAt: '11:00' }).key).not.toBe(first.key);
});
