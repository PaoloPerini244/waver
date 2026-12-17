import { demoAccessRequestSchema } from '@waver/shared';
import { Router } from 'express';
import { byIp, limitStoreOf, rateLimit } from '../../http/rate-limit.ts';
import type { DemoInvites } from './invites.ts';

/**
 * `POST /demo/access`: comprueba un código del bot sin gastar mensajes (cada carga de `/probar`
 * lo llama). Adivinar códigos lo frena el tope de fallos por IP de `check`.
 */
export function demoRoutes({ demoInvites }: { demoInvites: DemoInvites }): Router {
  const router = Router();
  router.post(
    '/access',
    rateLimit('demo-access-ip', { limit: 60, windowMs: 60_000 }, byIp),
    async (req, res) => {
      const { code } = demoAccessRequestSchema.parse(req.body);
      const access = await demoInvites.check(limitStoreOf(req), {
        code,
        kind: 'bot',
        who: byIp(req),
      });
      res.set('Cache-Control', 'no-store').json(access);
    },
  );
  return router;
}
