import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../../db/schema.ts';

/** Lo que mira el panel de la plataforma en Seguridad, Operación y Privacidad. */
export type PlatformEventKind =
  | 'login.failed'
  | 'mfa.failed'
  | 'rate.limited'
  | `security.${string}`
  | 'privacy.export'
  | 'privacy.delete'
  | 'api.error'
  | 'cron.run';

export interface PlatformEventInput {
  /** Cuenta involucrada, si hay (nunca el mail ni la IP). */
  userId?: string | null | undefined;
  /** Datos técnicos mínimos (ruta, método, tareas): nada personal. */
  data?: Record<string, unknown>;
}

/**
 * Agrega una fila a `platform_events`. No frena lo que se estaba haciendo: si no se puede
 * guardar, queda en los logs.
 */
export async function recordPlatformEvent(
  db: Kysely<Database>,
  logger: Pick<Logger, 'warn'>,
  kind: PlatformEventKind,
  { userId = null, data = {} }: PlatformEventInput = {},
): Promise<void> {
  try {
    await db
      .insertInto('platform_events')
      .values({ kind, user_id: userId, data: JSON.stringify(data) })
      .execute();
  } catch (err) {
    logger.warn({ err, kind }, 'no se pudo guardar el evento de la plataforma');
  }
}
