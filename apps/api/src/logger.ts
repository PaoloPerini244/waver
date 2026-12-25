import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type { Config } from './config.ts';

// Rutas que llevan un token secreto en la URL (comprobante de turno e invitación).
const tokenInPath = /\/(public\/bookings|invitations)\/[^/?#]+/g;

/** Saca de la URL los tokens del camino antes de registrarla (la query no lleva secretos). */
export function maskUrl(url: string): string {
  return url.replace(tokenInPath, '/$1/[oculto]');
}

export function createLogger(
  config: Pick<Config, 'LOG_LEVEL' | 'NODE_ENV'>,
  destination?: DestinationStream,
): Logger {
  const options: LoggerOptions = {
    level: config.LOG_LEVEL,
    // Nunca se registran cookies, contraseñas ni tokens (ver 🔐 Seguridad).
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'req.headers["x-cron-secret"]',
        'req.headers["x-proxy-secret"]',
        'req.headers["x-client-ip"]',
        'req.headers["x-booking-token"]',
        // Las páginas de la web llevan tokens en la URL (restablecer clave, verificar mail,
        // invitación) y el navegador la manda entera en el Referer al mismo origen.
        'req.headers.referer',
        'req.params.token',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
      ],
      censor: '[oculto]',
    },
    ...(config.NODE_ENV === 'development' && {
      transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss' } },
    }),
  };
  return destination ? pino(options, destination) : pino(options);
}
