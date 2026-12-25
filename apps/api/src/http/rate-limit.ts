import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.ts';
import { AppError } from './errors.ts';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

/**
 * Dónde se cuentan los intentos. En producción, Postgres (`rate_limits`): los límites valen
 * entre reinicios y con varias instancias de la API. En memoria, para los tests unitarios.
 */
export interface LimitStore {
  /**
   * Suma un intento a la clave y devuelve cuántos lleva y cuándo se libera (ms). La ventana es
   * fija; con `slide`, cada intento la estira (se olvida tras `windowMs` sin intentos).
   */
  hit(key: string, windowMs: number, slide?: boolean): Promise<{ count: number; resetAt: number }>;
  /** Intentos vigentes de la clave. */
  count(key: string): Promise<number>;
  reset(key: string): Promise<void>;
  /** Borra lo vencido (tarea programada). */
  purge(): Promise<void>;
}

export function createMemoryLimitStore(now: () => number = Date.now): LimitStore {
  const entries = new Map<string, { count: number; resetAt: number }>();
  const current = (key: string) => {
    const entry = entries.get(key);
    if (entry && entry.resetAt <= now()) entries.delete(key);
    return entries.get(key);
  };
  return {
    hit(key, windowMs, slide = false) {
      const time = now();
      if (entries.size > 10_000) {
        for (const [k, entry] of entries) if (entry.resetAt <= time) entries.delete(k);
      }
      const entry = current(key) ?? { count: 0, resetAt: time + windowMs };
      entry.count += 1;
      if (slide) entry.resetAt = time + windowMs;
      entries.set(key, entry);
      return Promise.resolve({ ...entry });
    },
    count(key) {
      return Promise.resolve(current(key)?.count ?? 0);
    },
    reset(key) {
      entries.delete(key);
      return Promise.resolve();
    },
    purge() {
      for (const [k, entry] of entries) if (entry.resetAt <= now()) entries.delete(k);
      return Promise.resolve();
    },
  };
}

/** La clave se guarda como hash: la tabla no junta mails ni IPs. */
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export function createPgLimitStore(db: Kysely<Database>): LimitStore {
  return {
    async hit(key, windowMs, slide = false) {
      // Una sola sentencia: dos pedidos a la vez no se pisan la cuenta.
      const { rows } = await sql<{ count: number; reset_at: Date }>`
        insert into rate_limits as r (key, count, expires_at)
        values (${hashKey(key)}, 1, now() + make_interval(secs => ${windowMs / 1000}))
        on conflict (key) do update set
          count = case when r.expires_at <= now() then 1 else r.count + 1 end,
          expires_at = case when r.expires_at <= now() or ${slide}
            then excluded.expires_at else r.expires_at end
        returning count, expires_at as reset_at`.execute(db);
      const row = rows[0];
      if (!row) throw new Error('rate_limits no devolvió la fila');
      return { count: row.count, resetAt: row.reset_at.getTime() };
    },
    async count(key) {
      const row = await db
        .selectFrom('rate_limits')
        .select('count')
        .where('key', '=', hashKey(key))
        .where('expires_at', '>', sql<Date>`now()`)
        .executeTakeFirst();
      return row?.count ?? 0;
    },
    async reset(key) {
      await db.deleteFrom('rate_limits').where('key', '=', hashKey(key)).execute();
    },
    async purge() {
      await db
        .deleteFrom('rate_limits')
        .where('expires_at', '<=', sql<Date>`now()`)
        .execute();
    },
  };
}

/** El almacén de la app (lo pone `createApp`). */
export function limitStoreOf(req: Request): LimitStore {
  return req.app.locals.limitStore as LimitStore;
}

/**
 * Middleware que aplica el límite `name` a la clave que devuelve `keyOf` (sin clave, no limita:
 * por ejemplo, un cuerpo sin mail). El nombre separa las cuentas de cada límite.
 */
export function rateLimit(
  name: string,
  { limit, windowMs }: RateLimitRule,
  keyOf: (req: Request, res: Response) => string | undefined,
): RequestHandler {
  return async (req, res, next) => {
    const key = keyOf(req, res);
    if (key === undefined) {
      next();
      return;
    }
    const { count, resetAt } = await limitStoreOf(req).hit(`${name}|${key}`, windowMs);
    if (count > limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
      throw new AppError(429, 'RATE_LIMITED', 'Demasiados intentos. Probá de nuevo en un rato.');
    }
    next();
  };
}

export const byIp = (req: Request): string => req.ip ?? 'desconocida';

/** Clave por cuenta: el mail del cuerpo, en minúsculas. */
export const byBodyEmail = (req: Request): string | undefined => {
  const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : undefined;
};

/** Clave por cuenta e IP: quien falla desde otra IP no bloquea al dueño de la cuenta. */
export const byBodyEmailAndIp = (req: Request): string | undefined => {
  const email = byBodyEmail(req);
  return email === undefined ? undefined : `${email}|${byIp(req)}`;
};

export interface FailureDelay {
  /** Cuánto esperar (ms) antes de probar la contraseña de esta clave. */
  delayFor(key: string): Promise<number>;
  fail(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}

/**
 * Demora progresiva por cuenta en vez de bloqueo: pasados `limit` fallos seguidos, cada intento
 * espera el doble (1 s, 2 s, 4 s… hasta 10 s). Frena a quien prueba contraseñas sin dejar afuera
 * al dueño, que entra igual con la suya. Se olvida tras `windowMs` sin fallos o al entrar bien.
 */
export function createFailureDelay(
  { limit, windowMs }: RateLimitRule,
  store: LimitStore,
): FailureDelay {
  const keyOf = (key: string) => `login-fail|${key}`;
  return {
    async delayFor(key) {
      const count = await store.count(keyOf(key));
      return count < limit ? 0 : Math.min(1000 * 2 ** (count - limit), 10_000);
    },
    async fail(key) {
      await store.hit(keyOf(key), windowMs, true);
    },
    reset(key) {
      return store.reset(keyOf(key));
    },
  };
}
