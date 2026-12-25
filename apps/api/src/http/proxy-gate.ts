import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError } from './errors.ts';

const ipPattern = /^[0-9a-f.:]{2,45}$/i;

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * En producción, la API se usa solo a través del Worker del front en Cloudflare (D44, D57):
 * ese Worker manda `X-Proxy-Secret` y la IP real del cliente en `X-Client-IP` (sale de
 * `CF-Connecting-IP`, que no se puede falsificar). Sin el secreto, la API responde 403, así nadie
 * se saltea el proxy para inventar su IP y esquivar los límites por IP. `/health` e `/internal`
 * van antes de esta puerta: el Worker de cron las llama directo a Render.
 */
export function proxyGate(proxySecret: string): RequestHandler {
  return (req, _res, next) => {
    const secret = req.get('x-proxy-secret');
    if (!secret || !sameSecret(secret, proxySecret)) {
      throw new AppError(403, 'FORBIDDEN', 'Acceso directo no permitido');
    }
    const clientIp = req.get('x-client-ip');
    if (clientIp && ipPattern.test(clientIp)) {
      Object.defineProperty(req, 'ip', { value: clientIp, configurable: true });
    }
    next();
  };
}
