import { sql } from 'kysely';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { checkDatabase, createDatabase } from '../../src/db/database.ts';
import { migrateToLatest } from '../../src/db/migrator.ts';
import type { AccountsService } from '../../src/modules/accounts/service.ts';
import type { AvailabilityService } from '../../src/modules/availability/service.ts';
import type { BookingsService } from '../../src/modules/bookings/service.ts';
import type { BusinessesService } from '../../src/modules/businesses/service.ts';
import type { CatalogService } from '../../src/modules/catalog/service.ts';
import type { PrivacyService } from '../../src/modules/privacy/service.ts';
import type { PlatformService } from '../../src/modules/platform/service.ts';
import type { FilesCleanup } from '../../src/modules/files/cleanup.ts';
import type { DemoInvites } from '../../src/modules/demo/invites.ts';
import type { PaymentsService } from '../../src/modules/payments/service.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 2 });

afterAll(() => db.destroy());

describe('base de datos', () => {
  it('el usuario de la base tiene tiempos máximos de consulta y de transacción abierta', async () => {
    // El rol aplica desde la próxima conexión: una conexión nueva, después de migrar.
    const fresh = createDatabase(url, { max: 1 });
    try {
      const { rows } = await sql<{ statement: string; idle: string }>`
        select current_setting('statement_timeout') as statement,
               current_setting('idle_in_transaction_session_timeout') as idle`.execute(fresh);
      expect(rows[0]).toEqual({ statement: '15s', idle: '30s' });
    } finally {
      await fresh.destroy();
    }
  });

  it('las migraciones dejan instalada la extensión citext', async () => {
    const { rows } = await sql<{ ok: boolean }>`
      select exists (select 1 from pg_extension where extname = 'citext') as ok
    `.execute(db);
    expect(rows[0]?.ok).toBe(true);
  });

  it('volver a migrar (con el dueño) no hace nada', async () => {
    const ownerUrl = process.env.MIGRATION_DATABASE_URL;
    if (!ownerUrl) throw new Error('Falta MIGRATION_DATABASE_URL para los tests de integración');
    const owner = createDatabase(ownerUrl, { max: 1 });
    try {
      const { error, results } = await migrateToLatest(owner);
      expect(error).toBeUndefined();
      expect(results).toEqual([]);
    } finally {
      await owner.destroy();
    }
  });

  it('GET /api/v1/health/ready responde OK con la base conectada', async () => {
    const app = createApp({
      demoInvites: {} as DemoInvites,
      accounts: {} as AccountsService,
      businesses: {} as BusinessesService,
      catalog: {} as CatalogService,
      payments: {} as PaymentsService,
      files: {} as FilesCleanup,
      privacy: {} as PrivacyService,
      platform: { record: () => Promise.resolve() } as unknown as PlatformService,
      cronSecret: 's'.repeat(32),
      drainQueue: () => Promise.resolve(),
      availability: {} as AvailabilityService,
      bookings: {} as BookingsService,
      appUrl: 'http://localhost:5180',
      logger: pino({ level: 'silent' }),
      checkDatabase: () => checkDatabase(db),
    });
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'OK', database: 'UP' });

    // Toca la base: tiene límite por IP (30 por minuto).
    for (let i = 1; i < 30; i++) await request(app).get('/api/v1/health/ready').expect(200);
    const limited = await request(app).get('/api/v1/health/ready');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });
});
