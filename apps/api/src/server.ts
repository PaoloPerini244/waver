import { createDemoBotData } from './modules/bot/demo-data.ts';
import { createFakeLlm } from './modules/bot/fake-llm.ts';
import { createGeminiLlm } from './modules/bot/gemini-llm.ts';
import { createDemoChat } from './modules/demo/chat.ts';
import { createDemoInvites } from './modules/demo/invites.ts';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { checkDatabase, createDatabase } from './db/database.ts';
import { createPgLimitStore } from './http/rate-limit.ts';
import { createLogger } from './logger.ts';
import { createPwnedCheck } from './modules/accounts/passwords.ts';
import { createAccountsService } from './modules/accounts/service.ts';
import { createAvailabilityService } from './modules/availability/service.ts';
import { createBookingsService } from './modules/bookings/service.ts';
import { createBusinessesService } from './modules/businesses/service.ts';
import { createCatalogService } from './modules/catalog/service.ts';
import { relaxedAuthLimits } from './modules/accounts/routes.ts';
import { createFilesCleanup } from './modules/files/cleanup.ts';
import { createPrivacyService } from './modules/privacy/service.ts';
import { createS3Storage } from './modules/files/storage.ts';
import { createMailSender } from './modules/notifications/mail.ts';
import { createJobQueue } from './modules/notifications/queue.ts';
import { createPaymentsService } from './modules/payments/service.ts';
import { createPlatformService } from './modules/platform/service.ts';

const config = loadConfig();
const logger = createLogger(config);
const db = createDatabase(config.DATABASE_URL);
// pg-boss va por la conexión directa (sin pooler). Las dos cadenas son del usuario turnok_api.
const queue = await createJobQueue(config.DATABASE_URL_DIRECT, logger);

const mailSender = createMailSender(config, logger);
const accounts = createAccountsService({
  db,
  queue,
  mailSender,
  logger,
  appUrl: config.APP_URL,
  tokenSecret: config.SESSION_SECRET,
  // En producción MFA_KEY es obligatoria (config.ts): rotar SESSION_SECRET no borra los segundos factores.
  mfaKey: config.MFA_KEY ?? config.SESSION_SECRET,
  isPasswordPwned: createPwnedCheck(logger),
});
// El almacenamiento (S3) es opcional en desarrollo: sin él, las subidas responden 503 (ver config.ts).
const {
  S3_ENDPOINT,
  S3_REGION,
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
  S3_BUCKET_PUBLIC,
  S3_BUCKET_PRIVATE,
  S3_PUBLIC_BASE_URL,
} = config;
const storage =
  S3_ENDPOINT &&
  S3_REGION &&
  S3_ACCESS_KEY_ID &&
  S3_SECRET_ACCESS_KEY &&
  S3_BUCKET_PUBLIC &&
  S3_BUCKET_PRIVATE &&
  S3_PUBLIC_BASE_URL
    ? createS3Storage({
        S3_ENDPOINT,
        S3_REGION,
        S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY,
        S3_BUCKET_PUBLIC,
        S3_BUCKET_PRIVATE,
        S3_PUBLIC_BASE_URL,
      })
    : undefined;
const businesses = createBusinessesService({
  db,
  queue,
  mailSender,
  logger,
  appUrl: config.APP_URL,
  tokenSecret: config.SESSION_SECRET,
  storage,
});
const payments = createPaymentsService({ db, queue, logger, storage });
const catalog = createCatalogService({ db });
const availability = createAvailabilityService({ db });
const bookings = createBookingsService({
  db,
  queue,
  mailSender,
  logger,
  appUrl: config.APP_URL,
  tokenSecret: config.SESSION_SECRET,
  expireOverdue: () => payments.expireOverdue(),
});

for (const [name, handler] of Object.entries({
  ...accounts.jobHandlers,
  ...businesses.jobHandlers,
  ...bookings.jobHandlers,
})) {
  await queue.register(name, handler);
}
// Lo que quedó pendiente de la corrida anterior sale al arrancar.
void queue.drain();

const llm = config.GEMINI_API_KEY
  ? createGeminiLlm(config.GEMINI_API_KEY)
  : config.BOT_FAKE_LLM
    ? createFakeLlm()
    : undefined;
if (!llm) logger.warn('Sin GEMINI_API_KEY: el bot de /probar responde 503');
const demoChat =
  llm &&
  createDemoChat({
    db,
    llm,
    model: config.BOT_MODEL,
    data: createDemoBotData({ businesses, catalog, bookings }),
    budgetUsd: config.BOT_DAILY_BUDGET_USD,
    maxPerSession: config.BOT_MAX_PER_SESSION,
    logger,
  });

const app = createApp({
  logger,
  limitStore: createPgLimitStore(db),
  ...(config.NODE_ENV === 'test' && { authLimits: relaxedAuthLimits }),
  accounts,
  businesses,
  catalog,
  availability,
  bookings,
  payments,
  files: createFilesCleanup({ db, logger, storage }),
  privacy: createPrivacyService({ db, logger, storage }),
  platform: createPlatformService({ db, logger, version: process.env.RENDER_GIT_COMMIT }),
  demoInvites: createDemoInvites({ db }),
  demoChat,
  platformAdmins: config.PLATFORM_ADMINS,
  cronSecret: config.CRON_SECRET,
  drainQueue: async () => {
    await queue.maintain();
    await queue.drain();
  },
  appUrl: config.APP_URL,
  checkDatabase: () => checkDatabase(db),
  publicFilesUrl: config.S3_PUBLIC_BASE_URL,
  proxySecret: config.PROXY_SECRET,
  version: process.env.RENDER_GIT_COMMIT,
});

const server = app.listen(config.PORT, () => {
  logger.info(`API escuchando en http://localhost:${config.PORT}`);
});

function shutdown(signal: string) {
  logger.info({ signal }, 'cerrando la API');
  server.close(() => {
    void queue
      .stop()
      .then(() => db.destroy())
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
