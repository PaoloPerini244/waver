import type { RequestHandler } from 'express';
import { AppError } from './errors.ts';

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Contra CSRF (ver 🔐 Seguridad): todo pedido que cambia algo tiene que venir del
 * propio sitio. Si el navegador manda `Origin`, tiene que ser el de la app; si no lo
 * manda, `Sec-Fetch-Site` no puede decir que viene de otro sitio.
 */
export function originCheck(appUrl: string): RequestHandler {
  const allowed = new URL(appUrl).origin;
  return (req, _res, next) => {
    if (safeMethods.has(req.method)) {
      next();
      return;
    }
    const origin = req.get('origin');
    const fetchSite = req.get('sec-fetch-site');
    const crossSite = origin
      ? origin !== allowed
      : fetchSite === 'cross-site' || fetchSite === 'same-site';
    if (crossSite) throw new AppError(403, 'FORBIDDEN', 'Origen no permitido');
    next();
  };
}
