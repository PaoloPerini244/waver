import { pino } from 'pino';
import type { Kysely } from 'kysely';
import { createApp } from '../../src/app.ts';
import type { DemoChat } from '../../src/modules/demo/chat.ts';
import { createDemoInvites } from '../../src/modules/demo/invites.ts';
import { checkDatabase } from '../../src/db/database.ts';
import type { Database } from '../../src/db/schema.ts';
import { relaxedAuthLimits, type AuthLimits } from '../../src/modules/accounts/routes.ts';
import { createAccountsService } from '../../src/modules/accounts/service.ts';
import { createAvailabilityService } from '../../src/modules/availability/service.ts';
import { createBookingsService } from '../../src/modules/bookings/service.ts';
import { createPaymentsService } from '../../src/modules/payments/service.ts';
import { createBusinessesService } from '../../src/modules/businesses/service.ts';
import { createCatalogService } from '../../src/modules/catalog/service.ts';
import { createFilesCleanup } from '../../src/modules/files/cleanup.ts';
import { createPlatformService } from '../../src/modules/platform/service.ts';
import { createPrivacyService } from '../../src/modules/privacy/service.ts';
import type { FileStorage } from '../../src/modules/files/storage.ts';
import type { MailSender } from '../../src/modules/notifications/mail.ts';
import type { JobQueue } from '../../src/modules/notifications/queue.ts';

export const appUrl = 'http://localhost:5180';
export const logger = pino({ level: 'silent' });

/** Límites de intentos que no molestan a los tests (los reales se prueban en accounts.test). */
export const cronSecret = 'c'.repeat(32);

export const relaxedLimits = relaxedAuthLimits;

/** La API entera con dependencias de prueba (mails en memoria, almacenamiento en memoria). */
export interface DemoServices {
  businesses: ReturnType<typeof createBusinessesService>;
  catalog: ReturnType<typeof createCatalogService>;
  bookings: ReturnType<typeof createBookingsService>;
}

export function buildTestApp(deps: {
  db: Kysely<Database>;
  queue: JobQueue;
  mails: MailSender;
  storage?: FileStorage;
  authLimits?: AuthLimits;
  isPasswordPwned?: (password: string) => Promise<boolean>;
  now?: () => Date;
  /** Para simular pedidos que llegan por el proxy del Worker del front con la IP del cliente. */
  proxySecret?: string;
  /** Los tests del segundo factor lo prenden; el resto no lo activa en cada administrador. */
  requireAdminMfa?: boolean;
  /** Crear cuenta pide código (apagado salvo en los tests de invitaciones). */
  requireSignupInvite?: boolean;
  /** El chat del bot; como función, con los servicios de la app (para reservar de verdad). */
  demoChat?: DemoChat | ((services: DemoServices) => DemoChat);
  /** Mails del panel de la plataforma (`PLATFORM_ADMINS`). */
  platformAdmins?: string[];
}) {
  const { db, queue, mails } = deps;
  const common = { db, queue, mailSender: mails, logger, appUrl, tokenSecret: 'x'.repeat(32) };
  const accounts = createAccountsService({
    ...common,
    mfaKey: 'm'.repeat(32),
    ...(deps.now && { now: deps.now }),
    isPasswordPwned: deps.isPasswordPwned ?? (() => Promise.resolve(false)),
  });
  const businesses = createBusinessesService({ ...common, storage: deps.storage });
  const payments = createPaymentsService({
    db,
    queue,
    logger,
    storage: deps.storage,
    ...(deps.now && { now: deps.now }),
  });
  const bookings = createBookingsService({
    ...common,
    expireOverdue: () => payments.expireOverdue(),
    ...(deps.now && { now: deps.now }),
  });
  const catalog = createCatalogService({ db });
  const demoChat =
    typeof deps.demoChat === 'function'
      ? deps.demoChat({ businesses, catalog, bookings })
      : deps.demoChat;
  const app = createApp({
    logger,
    accounts,
    businesses,
    catalog,
    availability: createAvailabilityService({ db }),
    bookings,
    payments,
    files: createFilesCleanup({
      db,
      logger,
      storage: deps.storage,
      ...(deps.now && { now: deps.now }),
    }),
    privacy: createPrivacyService({
      db,
      logger,
      storage: deps.storage,
      ...(deps.now && { now: deps.now }),
    }),
    cronSecret,
    drainQueue: () => queue.drain(),
    appUrl,
    authLimits: deps.authLimits ?? relaxedLimits,
    proxySecret: deps.proxySecret,
    requireAdminMfa: deps.requireAdminMfa ?? false,
    platform: createPlatformService({ db, logger }),
    platformAdmins: deps.platformAdmins ?? [],
    demoInvites: createDemoInvites({ db }),
    requireSignupInvite: deps.requireSignupInvite ?? false,
    demoChat,
    checkDatabase: () => checkDatabase(db),
  });
  return {
    app,
    accounts,
    businesses,
    bookings,
    payments,
    jobHandlers: {
      ...accounts.jobHandlers,
      ...businesses.jobHandlers,
      ...bookings.jobHandlers,
    },
  };
}
