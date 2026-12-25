import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { createMemoryStorage } from '../../src/modules/files/storage.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { demoPassword, demoSlug, demoUsers } from '@waver/shared';
import { seedDemo } from '../../src/scripts/seed-demo.ts';
import { buildTestApp, logger } from './harness.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
// El seed lo corre el dueño de la base (nightly), como en producción: borra auditoría de la demo.
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl) throw new Error('Falta MIGRATION_DATABASE_URL para los tests de integración');
const owner = createDatabase(ownerUrl, { max: 1 });
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  app = buildTestApp({
    db,
    queue,
    mails: createMemoryMailSender(),
    storage: createMemoryStorage(),
  }).app;
});

afterAll(async () => {
  await queue.stop();
  await db.destroy();
  await owner.destroy();
});

describe('seed de la demo', () => {
  it('se puede correr dos veces seguidas y deja la demo usable', async () => {
    await seedDemo(owner);
    await seedDemo(owner);

    const page = await request(app).get(`/api/v1/public/businesses/${demoSlug}`).expect(200);
    expect(page.body.business.name).toBe('Peluquería Demo');

    const bookings = await db
      .selectFrom('bookings')
      .innerJoin('businesses', 'businesses.id', 'bookings.business_id')
      .select('bookings.status')
      .where('businesses.slug', '=', demoSlug)
      .execute();
    expect(bookings.map((row) => row.status).sort()).toEqual([
      'completed',
      'confirmed',
      'confirmed',
      'pending_payment',
    ]);

    for (const user of demoUsers) {
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: demoPassword })
        .expect(200);
    }
  });
});
