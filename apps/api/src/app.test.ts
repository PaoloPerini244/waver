import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createLogger } from './logger.ts';
import type { AccountsService } from './modules/accounts/service.ts';
import type { AvailabilityService } from './modules/availability/service.ts';
import type { BookingsService } from './modules/bookings/service.ts';
import type { BusinessesService } from './modules/businesses/service.ts';
import type { CatalogService } from './modules/catalog/service.ts';
import type { PrivacyService } from './modules/privacy/service.ts';
import type { PlatformService } from './modules/platform/service.ts';
import type { FilesCleanup } from './modules/files/cleanup.ts';
import type { DemoInvites } from './modules/demo/invites.ts';
import type { PaymentsService } from './modules/payments/service.ts';

// Estos tests no tocan las cuentas ni los negocios.
const noAccounts = {
  accounts: { purgeExpired: () => Promise.resolve(4) } as unknown as AccountsService,
  businesses: {} as BusinessesService,
  catalog: {} as CatalogService,
  availability: {} as AvailabilityService,
  bookings: {
    sendReminders: () => Promise.resolve(3),
    completeFinished: () => Promise.resolve(1),
  } as unknown as BookingsService,
  payments: {
    expireOverdue: () => Promise.resolve(2),
    purgeOldReceipts: () => Promise.resolve(0),
  } as unknown as PaymentsService,
  files: { purgeOrphans: () => Promise.resolve(0) } as FilesCleanup,
  demoInvites: {} as DemoInvites,
  privacy: {} as PrivacyService,
  platform: {
    record: () => Promise.resolve(),
    purgeEvents: () => Promise.resolve(0),
  } as unknown as PlatformService,
  cronSecret: 's'.repeat(32),
  drainQueue: () => Promise.resolve(),
  appUrl: 'http://localhost:5180',
};

const logger = pino({ level: 'silent' });
const up = () => Promise.resolve();
const down = () => Promise.reject(new Error('sin conexión'));

describe('API base', () => {
  it('GET /api/v1/health/live responde OK sin tocar la base', async () => {
    const app = createApp({ ...noAccounts, logger, checkDatabase: down });
    const res = await request(app).get('/api/v1/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'OK' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /api/v1/health/ready responde OK si la base responde', async () => {
    const res = await request(createApp({ ...noAccounts, logger, checkDatabase: up })).get(
      '/api/v1/health/ready',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'OK', database: 'UP' });
  });

  it('GET /api/v1/health/ready responde 503 con el formato de error si la base no responde', async () => {
    const res = await request(createApp({ ...noAccounts, logger, checkDatabase: down })).get(
      '/api/v1/health/ready',
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'NOT_READY' });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('una ruta inexistente responde 404 con el formato común', async () => {
    const res = await request(createApp({ ...noAccounts, logger, checkDatabase: up })).get(
      '/api/v1/nada',
    );
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'No encontrado' });
  });

  it('un JSON mal formado responde 400 sin detalles internos', async () => {
    const res = await request(createApp({ ...noAccounts, logger, checkDatabase: up }))
      .post('/api/v1/health/live')
      .set('Content-Type', 'application/json')
      .send('{mal');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('manda las cabeceras de seguridad y no revela Express', async () => {
    const res = await request(
      createApp({
        ...noAccounts,
        logger,
        checkDatabase: up,
        publicFilesUrl: 'https://br-x.storage.c-1.us-east-1.aws.neon.tech/turnok-public',
      }),
    ).get('/api/v1/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toContain(
      "img-src 'self' https://br-x.storage.c-1.us-east-1.aws.neon.tech",
    );
  });

  it('reusa un X-Request-Id válido y descarta uno inválido', async () => {
    const app = createApp({ ...noAccounts, logger, checkDatabase: up });
    const id = '0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8a9b';
    const ok = await request(app).get('/api/v1/health/live').set('X-Request-Id', id);
    expect(ok.headers['x-request-id']).toBe(id);
    const bad = await request(app).get('/api/v1/health/live').set('X-Request-Id', '<script>');
    expect(bad.headers['x-request-id']).not.toBe('<script>');
  });

  it('POST /api/v1/internal/cron sin el secreto responde 401', async () => {
    const app = createApp({ logger, checkDatabase: up, ...noAccounts });
    const res = await request(app).post('/api/v1/internal/cron').set('X-Cron-Secret', 'otro');
    expect(res.status).toBe(401);
  });

  it('POST /api/v1/internal/cron con el secreto corre las tareas', async () => {
    const app = createApp({ logger, checkDatabase: up, ...noAccounts });
    const res = await request(app)
      .post('/api/v1/internal/cron')
      .set('X-Cron-Secret', 's'.repeat(32));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      expiredBookings: 2,
      reminders: 3,
      completedBookings: 1,
      expiredSessions: 4,
      orphanFiles: 0,
      oldReceipts: 0,
      oldPlatformEvents: 0,
    });
  });

  it('POST /api/v1/internal/cron sigue con las demás tareas si una falla y responde 500', async () => {
    const app = createApp({
      logger,
      checkDatabase: up,
      ...noAccounts,
      files: {
        purgeOrphans: () => Promise.reject(new Error('almacenamiento caído')),
      } as FilesCleanup,
    });
    const res = await request(app)
      .post('/api/v1/internal/cron')
      .set('X-Cron-Secret', 's'.repeat(32));
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ reminders: 3, oldReceipts: 0, failed: ['orphanFiles'] });
  });

  it('los logs no muestran el secreto del proxy, la IP del cliente ni tokens de la URL o del Referer', async () => {
    const lines: string[] = [];
    const sink = { write: (line: string) => lines.push(line) };
    const token = 't'.repeat(43);
    const app = createApp({
      ...noAccounts,
      bookings: { getByToken: () => Promise.resolve({}) } as unknown as BookingsService,
      logger: createLogger({ LOG_LEVEL: 'info', NODE_ENV: 'test' }, sink),
      checkDatabase: up,
      proxySecret: 'p'.repeat(32),
    });
    const res = await request(app)
      .get('/api/v1/public/booking')
      .set('X-Booking-Token', token)
      .set('X-Proxy-Secret', 'p'.repeat(32))
      .set('X-Client-IP', '203.0.113.7')
      .set('Referer', 'https://waver.paoloperini.dev/restablecer-clave?token=secreto-del-referer');
    expect(res.status).toBe(200);
    const log = lines.join('');
    expect(log).toContain('/api/v1/public/booking');
    expect(log).not.toContain(token);
    expect(log).not.toContain('p'.repeat(32));
    expect(log).not.toContain('203.0.113.7');
    expect(log).not.toContain('secreto-del-referer');
  });
});
