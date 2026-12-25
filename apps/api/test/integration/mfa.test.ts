import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { stepAt, totpCode } from '../../src/modules/accounts/totp.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

// Segundo factor y avisos (Hito 16). Corre contra el Postgres temporal del CI.
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
const mails = createMemoryMailSender();
// Reloj propio: cada código nuevo avanza un paso de 30 s (un código no sirve dos veces).
let clock = Date.now();
const now = () => new Date(clock);
const nextCode = (secret: string) => {
  clock += 30_000;
  return totpCode(secret, stepAt(now()));
};
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({ db, queue, mails, now, requireAdminMfa: true });
  for (const [name, handler] of Object.entries(built.jobHandlers)) {
    await queue.register(name, handler);
  }
  app = built.app;
});

afterAll(async () => {
  await queue.stop();
  await db.destroy();
});

const password = 'una clave bien larga';

async function mailsTo(email: string, subject: string) {
  await queue.drain();
  return mails.sent.filter((m) => m.to === email && m.subject.includes(subject));
}

/** Cuenta confirmada con la sesión abierta en `agent` (el enlace del mail abre la sesión). */
async function person() {
  const email = `mfa-${randomUUID()}@example.com`;
  await request(app).post('/api/v1/auth/register').send({ name: 'Ana', email, password });
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes('/verificar-mail'));
  const token = /token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
  return { email, agent };
}

/** Activa el segundo factor y devuelve el secreto y los códigos de recuperación. */
async function enable(agent: ReturnType<typeof request.agent>) {
  const setup = await agent.post('/api/v1/me/mfa/setup').send({ password });
  expect(setup.status).toBe(200);
  const { secret, uri } = setup.body as { secret: string; uri: string };
  expect(uri).toMatch(/^otpauth:\/\/totp\/Waver%3A.+\?secret=[A-Z2-7]+&issuer=Waver/);
  const res = await agent.post('/api/v1/me/mfa/enable').send({ code: nextCode(secret) });
  expect(res.status).toBe(200);
  return { secret, recoveryCodes: (res.body as { recoveryCodes: string[] }).recoveryCodes };
}

async function passwordStep(email: string, agent = request.agent(app)) {
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return { agent, res };
}

describe('activar el segundo factor', () => {
  it('pide la contraseña y un código válido; cierra las demás sesiones y avisa', async () => {
    const { email, agent } = await person();
    const other = request.agent(app);
    await other.post('/api/v1/auth/login').send({ email, password });
    expect((await other.get('/api/v1/me')).status).toBe(200);

    const wrongPassword = await agent.post('/api/v1/me/mfa/setup').send({ password: 'otra cosa' });
    expect(wrongPassword.status).toBe(422);
    const setup = await agent.post('/api/v1/me/mfa/setup').send({ password });
    const { secret } = setup.body as { secret: string };
    const wrong = await agent.post('/api/v1/me/mfa/enable').send({ code: '000000' });
    expect(wrong.status).toBe(422);

    const res = await agent.post('/api/v1/me/mfa/enable').send({ code: nextCode(secret) });
    expect(res.status).toBe(200);
    expect((res.body as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
    expect((await agent.get('/api/v1/me')).body).toMatchObject({ user: { mfaEnabled: true } });
    expect((await other.get('/api/v1/me')).status).toBe(401);
    expect(await agent.get('/api/v1/me/mfa')).toMatchObject({
      body: { enabled: true, required: false, recoveryCodesLeft: 10 },
    });
    expect(await mailsTo(email, 'Activaste el segundo factor')).toHaveLength(1);
    // El secreto se guarda cifrado.
    const row = await db
      .selectFrom('users')
      .select('totp_secret')
      .where('email', '=', email)
      .executeTakeFirstOrThrow();
    expect(row.totp_secret).not.toContain(secret);
  });
});

describe('entrar con segundo factor', () => {
  it('la contraseña sola no abre sesión; el código sí, una sola vez', async () => {
    const { email, agent: first } = await person();
    const { secret } = await enable(first);
    const { agent, res } = await passwordStep(email);
    expect(res.body).toEqual({ mfaRequired: true, method: 'totp' });
    expect(String(res.headers['set-cookie'])).not.toMatch(/(^|,\s*)sid=/);
    expect((await agent.get('/api/v1/me')).status).toBe(401);

    expect((await agent.post('/api/v1/auth/login/mfa').send({ code: '123456' })).status).toBe(401);
    const code = nextCode(secret);
    const ok = await agent.post('/api/v1/auth/login/mfa').send({ code });
    expect(ok.status).toBe(200);
    expect((await agent.get('/api/v1/me')).status).toBe(200);

    // El mismo código no sirve otra vez (otro login, mismo paso).
    const { agent: again } = await passwordStep(email);
    expect((await again.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(401);
  });

  it('un código de recuperación entra una sola vez y avisa', async () => {
    const { email, agent: first } = await person();
    const { recoveryCodes } = await enable(first);
    const code = (recoveryCodes[0] ?? '').toLowerCase();
    const { agent } = await passwordStep(email);
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(200);
    const [mail] = await mailsTo(email, 'código de recuperación');
    expect(mail?.text).toContain('Te quedan 9');

    const { agent: again } = await passwordStep(email);
    expect((await again.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(401);
  });

  it('el desafío admite 5 intentos', async () => {
    const { email, agent: first } = await person();
    const { secret } = await enable(first);
    const { agent } = await passwordStep(email);
    for (let i = 0; i < 5; i++) {
      expect((await agent.post('/api/v1/auth/login/mfa').send({ code: '000000' })).status).toBe(
        401,
      );
    }
    const res = await agent.post('/api/v1/auth/login/mfa').send({ code: nextCode(secret) });
    expect(res.status).toBe(400);
  });

  it('sin desafío no hay segundo paso', async () => {
    const res = await request(app).post('/api/v1/auth/login/mfa').send({ code: '123456' });
    expect(res.status).toBe(400);
  });

  it('restablecer la contraseña por mail no quita el segundo factor', async () => {
    const { email, agent: first } = await person();
    await enable(first);
    await request(app).post('/api/v1/auth/forgot-password').send({ email });
    await queue.drain();
    const mail = mails.sent.findLast(
      (m) => m.to === email && m.text.includes('/restablecer-clave'),
    );
    const token = /token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
    const reset = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'otra clave bien larga' });
    expect(reset.status).toBe(204);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'otra clave bien larga' });
    expect(res.body).toEqual({ mfaRequired: true, method: 'totp' });
  });

  it('desactivar pide contraseña y código; después se entra sin código', async () => {
    const { email, agent } = await person();
    const { secret } = await enable(agent);
    const bad = await agent.post('/api/v1/me/mfa/disable').send({ password, code: '000000' });
    expect(bad.status).toBe(422);
    const res = await agent
      .post('/api/v1/me/mfa/disable')
      .send({ password, code: nextCode(secret) });
    expect(res.status).toBe(204);
    expect(await mailsTo(email, 'Desactivaste')).toHaveLength(1);
    const { res: login } = await passwordStep(email);
    expect(login.body).toMatchObject({ user: { mfaEnabled: false } });
  });
});

describe('administradores', () => {
  it('sin segundo factor no entran al negocio; con él sí, y no lo pueden desactivar', async () => {
    const { agent } = await person();
    const created = await agent.post('/api/v1/businesses').send({
      name: 'Negocio MFA',
      slug: `mfa-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Cordoba',
    });
    expect(created.status).toBe(201);
    const id = (created.body as { business: { id: string } }).business.id;
    const blocked = await agent.get(`/api/v1/businesses/${id}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: { code: 'MFA_REQUIRED' } });
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ required: true });

    const { secret } = await enable(agent);
    expect((await agent.get(`/api/v1/businesses/${id}`)).status).toBe(200);
    const disable = await agent
      .post('/api/v1/me/mfa/disable')
      .send({ password, code: nextCode(secret) });
    expect(disable.status).toBe(409);
  });
});

describe('aviso de inicio de sesión nuevo', () => {
  it('avisa al entrar desde un dispositivo nuevo, no desde uno conocido ni la primera vez', async () => {
    const { email } = await person();
    expect(await mailsTo(email, 'Nuevo inicio de sesión')).toHaveLength(0);
    const { agent } = await passwordStep(email);
    expect(await mailsTo(email, 'Nuevo inicio de sesión')).toHaveLength(1);
    await passwordStep(email, agent);
    const sent = await mailsTo(email, 'Nuevo inicio de sesión');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('IP:');
  });
});
