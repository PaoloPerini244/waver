import { randomInt, timingSafeEqual } from 'node:crypto';
import type { MfaEmailPurpose } from '../../db/schema.ts';
import { hashToken } from './tokens.ts';

/** Reglas del código por mail (ver 🔐 Seguridad › Segundo factor). */
export const EMAIL_CODE_TTL_MS = 10 * 60_000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
/** Entre un envío y el siguiente. */
export const EMAIL_CODE_RESEND_AFTER_MS = 60_000;
export const EMAIL_CODE_SENDS_PER_HOUR = 5;
export const EMAIL_CODE_WINDOW_MS = 60 * 60_000;

/** 6 dígitos al azar (con ceros adelante). */
export function newEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * HMAC con `MFA_KEY` atado a la cuenta y al propósito: el código de entrar no sirve para
 * configurar, ni el de una cuenta para otra. Los E2E pisan este hash con uno conocido.
 */
export function hashEmailCode(code: string, userId: string, purpose: MfaEmailPurpose, key: string) {
  return hashToken(`email-code|${userId}|${purpose}|${code.trim()}`, key);
}

/** Compara dos hashes en tiempo constante. */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Si se puede mandar otro código: al menos un minuto desde el anterior y como mucho 5 por hora
 * (la ventana arranca en el primer envío). Devuelve cómo queda la ventana, o cuántos ms faltan.
 */
export function nextSend(
  previous: { sent_at: Date; window_started_at: Date; sends_in_window: number } | undefined,
  now: Date,
): { ok: true; windowStartedAt: Date; sendsInWindow: number } | { ok: false; retryInMs: number } {
  const at = now.getTime();
  if (!previous || at - previous.window_started_at.getTime() >= EMAIL_CODE_WINDOW_MS) {
    if (previous && at - previous.sent_at.getTime() < EMAIL_CODE_RESEND_AFTER_MS) {
      return {
        ok: false,
        retryInMs: EMAIL_CODE_RESEND_AFTER_MS - (at - previous.sent_at.getTime()),
      };
    }
    return { ok: true, windowStartedAt: now, sendsInWindow: 1 };
  }
  const sinceLast = at - previous.sent_at.getTime();
  if (sinceLast < EMAIL_CODE_RESEND_AFTER_MS) {
    return { ok: false, retryInMs: EMAIL_CODE_RESEND_AFTER_MS - sinceLast };
  }
  if (previous.sends_in_window >= EMAIL_CODE_SENDS_PER_HOUR) {
    return {
      ok: false,
      retryInMs: EMAIL_CODE_WINDOW_MS - (at - previous.window_started_at.getTime()),
    };
  }
  return {
    ok: true,
    windowStartedAt: previous.window_started_at,
    sendsInWindow: previous.sends_in_window + 1,
  };
}
