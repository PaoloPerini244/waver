import { describe, expect, it } from 'vitest';
import { hashEmailCode, newEmailCode, nextSend, sameHash } from './email-codes.ts';

const key = 'k'.repeat(32);
const at = (ms: number) => new Date(Date.UTC(2026, 11, 3) + ms);
const MINUTE = 60_000;

describe('código por mail', () => {
  it('son 6 dígitos, también con ceros adelante', () => {
    for (let i = 0; i < 200; i++) expect(newEmailCode()).toMatch(/^\d{6}$/);
  });

  it('el hash depende del código, la cuenta y el propósito', () => {
    const base = hashEmailCode('012345', 'u1', 'login', key);
    expect(hashEmailCode(' 012345 ', 'u1', 'login', key)).toBe(base);
    expect(base).not.toContain('012345');
    expect(hashEmailCode('012346', 'u1', 'login', key)).not.toBe(base);
    expect(hashEmailCode('012345', 'u2', 'login', key)).not.toBe(base);
    expect(hashEmailCode('012345', 'u1', 'setup', key)).not.toBe(base);
    expect(hashEmailCode('012345', 'u1', 'login', 'o'.repeat(32))).not.toBe(base);
  });

  it('compara hashes', () => {
    expect(sameHash('abc', 'abc')).toBe(true);
    expect(sameHash('abc', 'abd')).toBe(false);
    expect(sameHash('abc', 'abcd')).toBe(false);
  });
});

describe('límite de envíos', () => {
  it('el primero siempre sale', () => {
    expect(nextSend(undefined, at(0))).toEqual({
      ok: true,
      windowStartedAt: at(0),
      sendsInWindow: 1,
    });
  });

  it('pide un minuto entre envíos', () => {
    const previous = { sent_at: at(0), window_started_at: at(0), sends_in_window: 1 };
    expect(nextSend(previous, at(40_000))).toEqual({ ok: false, retryInMs: 20_000 });
    expect(nextSend(previous, at(MINUTE))).toMatchObject({ ok: true, sendsInWindow: 2 });
  });

  it('como mucho 5 por hora; la ventana se renueva después', () => {
    const previous = { sent_at: at(10 * MINUTE), window_started_at: at(0), sends_in_window: 5 };
    expect(nextSend(previous, at(20 * MINUTE))).toEqual({ ok: false, retryInMs: 40 * MINUTE });
    expect(nextSend(previous, at(60 * MINUTE))).toEqual({
      ok: true,
      windowStartedAt: at(60 * MINUTE),
      sendsInWindow: 1,
    });
  });
});
