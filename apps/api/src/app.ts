import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { maskUrl } from './logger.ts';
import { errorHandler, notFoundHandler } from './http/errors.ts';
import { reportErrors } from './modules/platform/report-errors.ts';
import { originCheck } from './http/origin-check.ts';
import { proxyGate } from './http/proxy-gate.ts';
import { byIp, createMemoryLimitStore, rateLimit, type LimitStore } from './http/rate-limit.ts';
import { accountRoutes, createRequireAuth, type AuthLimits } from './modules/accounts/routes.ts';
import type { AccountsService } from './modules/accounts/service.ts';
import type { AvailabilityService } from './modules/availability/service.ts';
import { bookingRoutes, bookingToken } from './modules/bookings/routes.ts';
import type { BookingsService } from './modules/bookings/service.ts';
import { businessRoutes } from './modules/businesses/routes.ts';
import type { BusinessesService } from './modules/businesses/service.ts';
import type { CatalogService } from './modules/catalog/service.ts';
import { cronRoutes } from './modules/cron/routes.ts';
import type { DemoInvites } from './modules/demo/invites.ts';
import type { DemoChat } from './modules/demo/chat.ts';
import { demoRoutes } from './modules/demo/routes.ts';
import { createDemoSandbox } from './modules/demo/sandbox.ts';
import type { FilesCleanup } from './modules/files/cleanup.ts';
import { healthRoutes, type HealthDeps } from './modules/health/routes.ts';
import { receiptRoutes } from './modules/payments/routes.ts';
import { platformRoutes } from './modules/platform/routes.ts';
import type { PlatformService } from './modules/platform/service.ts';
import type { PaymentsService } from './modules/payments/service.ts';
import type { PrivacyService } from './modules/privacy/service.ts';

export interface AppDeps extends HealthDeps {
  logger: Logger;
  accounts: AccountsService;
  businesses: BusinessesService;
  catalog: CatalogService;
  availability: AvailabilityService;
  bookings: BookingsService;
  payments: PaymentsService;
  files: FilesCleanup;
  privacy: PrivacyService;
  platform: PlatformService;
  /** Códigos de invitación de la portada (bot de `/probar` y crear cuenta). */
  demoInvites: DemoInvites;
  /** Bot de `/probar`; sin IA configurada, `POST /demo/chat` responde 503. */
  demoChat?: DemoChat | undefined;
  /** Crear cuenta pide código o invitación del equipo. Solo los tests lo apagan. */
  requireSignupInvite?: boolean;
  /** Mails de `PLATFORM_ADMINS` (en minúsculas): los únicos que ven `/platform/*`. */
  platformAdmins?: readonly string[];
  /** Secreto de `POST /internal/cron` (lo manda el Cloudflare Worker). */
  cronSecret: string;
  /** Procesa la cola de trabajos al final de las tareas programadas. */
  drainQueue: () => Promise<void>;
  /** URL pública del front: origen permitido y base de los enlaces de los mails. */
  appUrl: string;
  /** Dónde se cuentan los intentos (Postgres en el servidor; sin él, en memoria). */
  limitStore?: LimitStore;
  /** Solo para los tests: límites de intentos distintos de los de 🔗 API. */
  authLimits?: AuthLimits;
  /** Solo para los tests de integración: ver `BusinessRoutesDeps.requireAdminMfa`. */
  requireAdminMfa?: boolean;
  /** Dominio público del almacenamiento para las imágenes (CSP `img-src`). */
  publicFilesUrl?: string | undefined;
  /** Secreto del Worker del front: si está, la API solo atiende a través del proxy (D44). */
  proxySecret?: string | undefined;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createApp({
  logger,
  limitStore = createMemoryLimitStore(),
  publicFilesUrl,
  accounts,
  businesses,
  catalog,
  availability,
  bookings,
  payments,
  files,
  privacy,
  platform,
  demoInvites,
  demoChat,
  requireSignupInvite = true,
  platformAdmins = [],
  cronSecret,
  drainQueue,
  appUrl,
  authLimits,
  requireAdminMfa,
  proxySecret,
  ...deps
}: AppDeps): Express {
  const app = express();
  app.locals.limitStore = limitStore;
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(
    pinoHttp({
      logger,
      serializers: { req: (req: { url: string }) => ({ ...req, url: maskUrl(req.url) }) },
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && uuidPattern.test(incoming) ? incoming : randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", ...(publicFilesUrl ? [new URL(publicFilesUrl).origin] : [])],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
  );

  app.use(express.json({ limit: '100kb' }));

  const api = express.Router();
  api.use('/health', healthRoutes(deps));
  api.use(
    '/internal',
    rateLimit('internal-ip', { limit: 30, windowMs: 60_000 }, byIp),
    cronRoutes({
      cronSecret,
      tasks: {
        expiredBookings: () => payments.expireOverdue(),
        reminders: () => bookings.sendReminders(),
        completedBookings: () => bookings.completeFinished(),
        expiredSessions: async () => {
          await limitStore.purge();
          return accounts.purgeExpired();
        },
        orphanFiles: () => files.purgeOrphans(),
        oldReceipts: () => payments.purgeOldReceipts(),
        oldPlatformEvents: () => platform.purgeEvents(),
      },
      drain: drainQueue,
      onRun: ({ failed }) => platform.record('cron.run', { data: { failed } }),
    }),
  );
  if (proxySecret) api.use(proxyGate(proxySecret));
  api.use(originCheck(appUrl));
  api.use(rateLimit('api-ip', { limit: 300, windowMs: 60_000 }, byIp));
  const requireAuth = createRequireAuth(accounts, appUrl);
  const isPlatformAdmin = (email: string) => platformAdmins.includes(email.toLowerCase());
  api.use(
    accountRoutes({
      accounts,
      privacy,
      appUrl,
      limits: authLimits,
      limitStore,
      requireAuth,
      membershipsOf: (userId) => businesses.membershipsOf(userId),
      isPlatformAdmin,
      ...(requireSignupInvite && {
        checkSignup: async (req, input) => {
          if (
            input.invitationToken &&
            (await businesses.isInvitationPending(input.invitationToken))
          )
            return undefined;
          const { role } = await demoInvites.check(limitStore, {
            code: input.inviteCode,
            kind: 'signup',
            who: byIp(req),
            consume: true,
          });
          // Código por rol: la cuenta nueva entra con ese rol a su negocio de ejemplo.
          return role
            ? async (trx, userId) => {
                await createDemoSandbox(trx, { userId, role });
              }
            : undefined;
        },
      }),
    }),
  );
  api.use('/demo', demoRoutes({ demoInvites, demoChat }));
  api.use('/platform', platformRoutes({ platform, requireAuth, isPlatformAdmin }));
  api.use(
    receiptRoutes({
      payments,
      bookingIdByToken: (req) => bookings.idByToken(bookingToken(req)),
    }),
  );
  api.use(bookingRoutes({ bookings }));
  api.use(
    businessRoutes({
      businesses,
      catalog,
      availability,
      bookings,
      payments,
      requireAuth,
      requireAdminMfa,
    }),
  );
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(reportErrors(platform));
  app.use(errorHandler);
  return app;
}
