import {
  DEMO_CODE_HEADER,
  demoAccessRequestSchema,
  demoBusinessViewQuerySchema,
  demoChatRequestSchema,
} from '@waver/shared';
import { Router } from 'express';
import { AppError } from '../../http/errors.ts';
import { byIp, limitStoreOf, rateLimit } from '../../http/rate-limit.ts';
import type { DemoChat } from './chat.ts';
import type { DemoInvites } from './invites.ts';

const MINUTE = 60_000;

/**
 * `POST /demo/access`: comprueba un código del bot sin gastar mensajes (cada carga de `/probar`
 * lo llama). Adivinar códigos lo frena el tope de fallos por IP de `check`.
 *
 * `POST /demo/chat`: un mensaje al bot, con el código en `X-Demo-Code` (descuenta un mensaje de la
 * invitación). Sin IA configurada, 503.
 *
 * `GET /demo/business-view?sessionId=…`: el panel «Lo que ve el negocio» (solo lectura, con el
 * código en `X-Demo-Code`, sin gastar mensajes).
 */
export function demoRoutes({
  demoInvites,
  demoChat,
}: {
  demoInvites: DemoInvites;
  demoChat?: DemoChat | undefined;
}): Router {
  const router = Router();
  router.post(
    '/access',
    rateLimit('demo-access-ip', { limit: 60, windowMs: MINUTE }, byIp),
    async (req, res) => {
      const { code } = demoAccessRequestSchema.parse(req.body);
      const { label, expiresAt, remaining } = await demoInvites.check(limitStoreOf(req), {
        code,
        kind: 'bot',
        who: byIp(req),
      });
      res.set('Cache-Control', 'no-store').json({ label, expiresAt, remaining });
    },
  );
  router.post(
    '/chat',
    rateLimit('demo-chat-ip', { limit: 10, windowMs: MINUTE }, byIp),
    rateLimit('demo-chat-ip-day', { limit: 100, windowMs: 24 * 60 * MINUTE }, byIp),
    async (req, res) => {
      if (!demoChat) throw new AppError(503, 'NOT_READY', 'El bot de la demo no está activo');
      const body = demoChatRequestSchema.parse(req.body);
      const { inviteId } = await demoInvites.check(limitStoreOf(req), {
        code: req.get(DEMO_CODE_HEADER),
        kind: 'bot',
        who: byIp(req),
        consume: true,
      });
      res.set('Cache-Control', 'no-store').json(await demoChat.send(body, inviteId));
    },
  );
  router.get(
    '/business-view',
    rateLimit('demo-view-ip', { limit: 120, windowMs: MINUTE }, byIp),
    async (req, res) => {
      if (!demoChat) throw new AppError(503, 'NOT_READY', 'El bot de la demo no está activo');
      const { sessionId } = demoBusinessViewQuerySchema.parse(req.query);
      await demoInvites.check(limitStoreOf(req), {
        code: req.get(DEMO_CODE_HEADER),
        kind: 'bot',
        who: byIp(req),
      });
      res.set('Cache-Control', 'no-store').json(await demoChat.businessView(sessionId));
    },
  );
  return router;
}
