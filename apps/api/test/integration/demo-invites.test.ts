import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { generateDemoCode, hashDemoCode } from '../../src/modules/demo/invites.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];
const run = randomUUID().slice(0, 8);
const password = 'una clave bien larga';

async function invite(
  kind: 'bot' | 'signup',
  overrides: { days?: number; uses?: number; role?: 'admin' | 'staff' } = {},
) {
  const code = generateDemoCode();
  await db
    .insertInto('demo_invites')
    .values({
      code_hash: hashDemoCode(code),
      kind,
      label: `test ${run}`,
      expires_at: new Date(Date.now() + (overrides.days ?? 1) * 86_400_000),
      max_uses: overrides.uses ?? 1,
      role: overrides.role ?? null,
    })
    .execute();
  return code;
}

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  app = buildTestApp({
    db,
    queue,
    mails: createMemoryMailSender(),
    requireSignupInvite: true,
  }).app;
});

afterAll(async () => {
  await db.deleteFrom('demo_invites').where('label', '=', `test ${run}`).execute();
  await queue.stop();
  await db.destroy();
});

describe('POST /api/v1/demo/access', () => {
  it('deja pasar un código del bot vigente sin gastarlo', async () => {
    const code = await invite('bot', { uses: 5 });
    for (let i = 0; i < 2; i++) {
      const res = await request(app).post('/api/v1/demo/access').send({ code }).expect(200);
      expect(res.body).toMatchObject({ label: `test ${run}`, remaining: 5 });
    }
  });

  it('rechaza códigos inexistentes, vencidos y de crear cuenta', async () => {
    const wrong = await request(app)
      .post('/api/v1/demo/access')
      .send({ code: 'WV-0000-0000-0000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('DEMO_CODE_INVALID');
    const expired = await invite('bot', { days: -1 });
    const late = await request(app).post('/api/v1/demo/access').send({ code: expired });
    expect(late.body.error.code).toBe('DEMO_CODE_EXPIRED');
    const signup = await invite('signup');
    const other = await request(app).post('/api/v1/demo/access').send({ code: signup });
    expect(other.body.error.code).toBe('DEMO_CODE_INVALID');
  });
});

describe('POST /api/v1/demo/access con kind signup', () => {
  it('comprueba un código de crear cuenta sin gastarlo y dice su rol', async () => {
    const code = await invite('signup', { role: 'staff' });
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post('/api/v1/demo/access')
        .send({ code, kind: 'signup' })
        .expect(200);
      expect(res.body).toMatchObject({ remaining: 1, role: 'STAFF' });
    }
    const free = await invite('signup');
    const res = await request(app)
      .post('/api/v1/demo/access')
      .send({ code: free, kind: 'signup' })
      .expect(200);
    expect(res.body.role).toBeNull();
  });

  it('la base no acepta rol en un código del bot', async () => {
    await expect(invite('bot', { role: 'admin' })).rejects.toThrow(/demo_invites_role_check/);
  });
});

describe('POST /api/v1/auth/register con código por rol', () => {
  const membershipOf = (email: string) =>
    db
      .selectFrom('users')
      .innerJoin('business_members', 'business_members.user_id', 'users.id')
      .innerJoin('businesses', 'businesses.id', 'business_members.business_id')
      .select([
        'users.mfa_exempt',
        'business_members.role',
        'business_members.resource_id',
        'businesses.id as businessId',
        'businesses.slug',
      ])
      .where('users.email', '=', email)
      .execute();

  it.each(['admin', 'staff'] as const)(
    'con un código %s la cuenta entra con ese rol a su negocio de ejemplo',
    async (role) => {
      const email = `rol-${run}-${role}@example.com`;
      const inviteCode = await invite('signup', { role });
      await request(app)
        .post('/api/v1/auth/register')
        .send({ name: 'Invitada', email, password, inviteCode })
        .expect(202);
      const rows = await membershipOf(email);
      expect(rows).toHaveLength(1);
      const [row] = rows as [(typeof rows)[number]];
      expect(row).toMatchObject({ role, mfa_exempt: true });
      expect(row.slug).toMatch(/^ejemplo-[0-9a-z]{8}$/);
      expect(row.resource_id === null).toBe(role === 'admin');
      // Su propio negocio, con datos de ejemplo y nadie más adentro.
      const [members, bookings] = await Promise.all([
        db
          .selectFrom('business_members')
          .select('user_id')
          .where('business_id', '=', row.businessId)
          .execute(),
        db.selectFrom('bookings').select('id').where('business_id', '=', row.businessId).execute(),
      ]);
      expect(members).toHaveLength(1);
      expect(bookings.length).toBeGreaterThan(0);
    },
  );

  it('un código sin rol crea la cuenta sin negocio, como siempre', async () => {
    const email = `rol-${run}-libre@example.com`;
    const inviteCode = await invite('signup');
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Libre', email, password, inviteCode })
      .expect(202);
    expect(await membershipOf(email)).toHaveLength(0);
  });
});

describe('POST /api/v1/auth/register con invitación', () => {
  const body = (suffix: string) => ({
    name: 'Ana',
    email: `invite-${run}-${suffix}@example.com`,
    password,
  });

  it('sin código responde 401 y no crea la cuenta', async () => {
    const res = await request(app).post('/api/v1/auth/register').send(body('sin'));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('DEMO_CODE_REQUIRED');
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('email', '=', body('sin').email)
      .executeTakeFirst();
    expect(user).toBeUndefined();
  });

  it('con un código de cuenta vigente crea la cuenta y lo gasta', async () => {
    const inviteCode = await invite('signup');
    await request(app)
      .post('/api/v1/auth/register')
      .send({ ...body('con'), inviteCode })
      .expect(202);
    const again = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...body('otra'), inviteCode });
    expect(again.body.error.code).toBe('DEMO_CODE_EXHAUSTED');
  });

  it('un código del bot no sirve para crear cuenta', async () => {
    const inviteCode = await invite('bot', { uses: 10 });
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...body('bot'), inviteCode });
    expect(res.body.error.code).toBe('DEMO_CODE_INVALID');
  });
});
