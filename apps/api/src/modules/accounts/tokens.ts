import { createHmac, randomBytes } from 'node:crypto';

/** Token aleatorio de 32 bytes para la cookie de sesión y los enlaces de mail. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * En la base solo se guarda el HMAC del token (con `SESSION_SECRET`): quien lea
 * la base no puede usar las sesiones ni los enlaces.
 */
export function hashToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token).digest('base64url');
}
