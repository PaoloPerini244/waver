import type { HealthLive, HealthReady } from '@waver/shared';
import { Router } from 'express';
import { AppError } from '../../http/errors.ts';
import { byIp, rateLimit } from '../../http/rate-limit.ts';

export interface HealthDeps {
  /** Hace una consulta mínima a la base; rechaza si no responde. */
  checkDatabase: () => Promise<void>;
  /** Commit desplegado (`RENDER_GIT_COMMIT`): el deploy espera a ver el nuevo. */
  version?: string | undefined;
}

export function healthRoutes({ checkDatabase, version }: HealthDeps): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Vivo: no toca la base (lo llama el cron para que Render no se duerma).
  router.get('/live', (_req, res) => {
    const body: HealthLive = { status: 'OK', ...(version && { version }) };
    res.json(body);
  });

  // Listo: la API puede atender pedidos porque la base responde.
  // Toca la base: con límite, para que no sirva para despertarla o cansarla desde afuera.
  router.get(
    '/ready',
    rateLimit('ready-ip', { limit: 30, windowMs: 60_000 }, byIp),
    async (req, res) => {
      try {
        await checkDatabase();
      } catch (err) {
        req.log.warn({ err }, 'la base no responde');
        throw new AppError(503, 'NOT_READY', 'La base de datos no responde');
      }
      const body: HealthReady = { status: 'OK', database: 'UP' };
      res.json(body);
    },
  );

  return router;
}
