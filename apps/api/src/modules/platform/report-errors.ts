import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../../http/errors.ts';
import type { PlatformService } from './service.ts';

/** Como mucho un evento por tipo y ruta cada minuto: un ataque no llena la tabla. */
const WINDOW_MS = 60_000;

/** Lo que responde 500 (o un 5xx propio): un error de la API para el panel. */
function isServerError(err: unknown): boolean {
  if (err instanceof AppError) return err.status >= 500;
  if (err instanceof ZodError) return false;
  const status = (err as { status?: unknown } | null)?.status;
  return !(typeof status === 'number' && status >= 400 && status < 500);
}

/**
 * Antes del `errorHandler`: deja en `platform_events` los bloqueos por intentos (`rate.limited`)
 * y los errores no controlados (`api.error`) con el método y la ruta, sin el cuerpo ni la query.
 */
export function reportErrors(
  platform: Pick<PlatformService, 'record'>,
  now = () => Date.now(),
): ErrorRequestHandler {
  const lastSeen = new Map<string, number>();
  return (err, req, _res, next) => {
    const kind =
      err instanceof AppError && err.code === 'RATE_LIMITED'
        ? 'rate.limited'
        : isServerError(err)
          ? 'api.error'
          : null;
    if (kind) {
      const path = (req.originalUrl.split('?')[0] ?? '').slice(0, 200);
      const key = `${kind} ${req.method} ${path}`;
      const at = now();
      const last = lastSeen.get(key);
      if (last === undefined || last + WINDOW_MS <= at) {
        if (lastSeen.size > 1000) lastSeen.clear();
        lastSeen.set(key, at);
        void platform.record(kind, { data: { method: req.method, path } });
      }
    }
    next(err);
  };
}
