import { createHash } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { Logger } from 'pino';

// argon2id (el algoritmo por defecto) con los parámetros mínimos que recomienda OWASP.
const argonOptions = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, argonOptions);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/**
 * ¿La contraseña apareció en filtraciones? Consulta Have I Been Pwned por k-anonimato:
 * solo viajan los primeros 5 caracteres del SHA-1. Si el servicio no responde a tiempo,
 * no bloquea el registro (ver 🔐 Seguridad).
 */
export function createPwnedCheck(
  logger: Logger,
  fetchImpl: typeof fetch = fetch,
): (password: string) => Promise<boolean> {
  return async (password) => {
    const digest = createHash('sha1').update(password).digest('hex').toUpperCase();
    const prefix = digest.slice(0, 5);
    const suffix = digest.slice(5);
    try {
      const res = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
        headers: { 'Add-Padding': 'true' },
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) throw new Error(`respondió ${res.status}`);
      const body = await res.text();
      return body.split('\n').some((line) => {
        const [candidate, count] = line.trim().split(':');
        return candidate === suffix && Number(count) > 0;
      });
    } catch (err) {
      logger.warn({ err }, 'Have I Been Pwned no respondió; se acepta la contraseña');
      return false;
    }
  };
}
