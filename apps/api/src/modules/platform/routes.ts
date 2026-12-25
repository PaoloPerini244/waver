import { platformAuditQuerySchema, platformListQuerySchema } from '@waver/shared';
import { Router, type RequestHandler } from 'express';
import { AppError } from '../../http/errors.ts';
import { idParam } from '../../http/params.ts';
import { rateLimit } from '../../http/rate-limit.ts';
import { authOf } from '../accounts/routes.ts';
import type { PlatformService } from './service.ts';

export interface PlatformRoutesDeps {
  platform: PlatformService;
  requireAuth: RequestHandler;
  isPlatformAdmin: (email: string) => boolean;
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'No encontrado');

/**
 * Panel de la plataforma (`/platform/*`), solo lectura. Para quien no está en `PLATFORM_ADMINS`
 * (también sin sesión) responde 404, como si no existiera; el administrador necesita además el
 * segundo factor activo.
 */
export function platformRoutes({
  platform,
  requireAuth,
  isPlatformAdmin,
}: PlatformRoutesDeps): Router {
  const router = Router();

  router.use(async (req, res, next) => {
    try {
      await requireAuth(req, res, (err?: unknown) => {
        if (err) throw err;
      });
    } catch {
      throw notFound();
    }
    const { user } = authOf(res);
    if (!isPlatformAdmin(user.email)) throw notFound();
    if (!user.mfaEnabled) {
      throw new AppError(
        403,
        'MFA_REQUIRED',
        'Para entrar al panel de la plataforma tenés que activar el segundo factor en Mi cuenta',
      );
    }
    if (user.mfaMethod !== 'totp') {
      throw new AppError(
        403,
        'MFA_APP_REQUIRED',
        'El panel de la plataforma pide el segundo factor con la app autenticadora: cambialo en Mi cuenta',
      );
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(
    rateLimit('platform-user', { limit: 60, windowMs: 60_000 }, (_req, res) => authOf(res).user.id),
  );

  router.get('/summary', async (_req, res) => {
    res.json(await platform.summary(authOf(res).user.id));
  });

  router.get('/businesses', async (req, res) => {
    const query = platformListQuerySchema.parse(req.query);
    res.json(await platform.businesses(authOf(res).user.id, query));
  });

  router.get('/businesses/:id', async (req, res) => {
    const business = await platform.business(authOf(res).user.id, idParam(req, 'id'));
    if (!business) throw notFound();
    res.json(business);
  });

  router.get('/users', async (req, res) => {
    const query = platformListQuerySchema.parse(req.query);
    res.json(await platform.users(authOf(res).user.id, query));
  });

  router.get('/security', async (_req, res) => {
    res.json(await platform.security(authOf(res).user.id));
  });

  router.get('/audit', async (req, res) => {
    const query = platformAuditQuerySchema.parse(req.query);
    res.json(await platform.audit(authOf(res).user.id, query));
  });

  router.get('/operation', async (_req, res) => {
    res.json(await platform.operation(authOf(res).user.id));
  });

  router.get('/privacy', async (_req, res) => {
    res.json(await platform.privacy(authOf(res).user.id));
  });

  return router;
}
