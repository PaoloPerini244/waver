import { describe, expect, it, vi } from 'vitest';
import { overBudget } from './budget.ts';

describe('overBudget', () => {
  it('deja pasar mientras queda margen', async () => {
    expect(await overBudget(() => Promise.resolve(0.99), 1, false)).toBeNull();
  });

  it('corta al llegar al tope y devuelve lo gastado', async () => {
    expect(await overBudget(() => Promise.resolve(1), 1, false)).toBe(1);
    expect(await overBudget(() => Promise.resolve(1.3), 1, false)).toBe(1.3);
  });

  it('los botones no consultan el gasto (no llaman a la IA)', async () => {
    const spent = vi.fn(() => Promise.resolve(5));
    expect(await overBudget(spent, 1, true)).toBeNull();
    expect(spent).not.toHaveBeenCalled();
  });
});
