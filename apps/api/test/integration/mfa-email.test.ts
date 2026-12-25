import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { stepAt, totpCode } from '../../src/modules/accounts/totp.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger } from './harness.ts';

// Segundo factor por mail (Hito 24). Corre contra el Postgres temporal del CI.
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
const mails = createMemoryMailSender();
// Reloj propio: cada envío avanza un minuto (el límite pide uno entre envíos).
let clock = Date.now();
const now = () => new Date(clock);
const tick = (ms = 61_000) => {
  clock += ms;
};
const adminEmail = `mfa-mail-admin-${randomUUID()}@example.com`;
let queue: JobQueue;
let app: ReturnType<typeof buildTestApp>['app'];
type Agent = ReturnType<typeof request.agent>;

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildTestApp({
    db,
    queue,
    mails,
    now,
    requireAdminMfa: true,
    platformAdmins: [adminEmail],
  });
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

/** Cuenta confirmada con la sesión abierta en `agent`. */
async function person(email = `mfa-mail-${randomUUID()}@example.com`) {
  await request(app).post('/api/v1/auth/register').send({ name: 'Ana', email, password });
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes('/verificar-mail'));
  const token = /token=([\w-]+)/.exec(mail?.text ?? '')?.[1];
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
  return { email, agent };
}

/** Último código que llegó al mail con ese asunto. */
async function lastCode(email: string, subject: string) {
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.subject === subject);
  const code = /^(\d{6})$/m.exec(mail?.text ?? '')?.[1];
  expect(code).toBeDefined();
  return code as string;
}

const setupCode = (email: string) => lastCode(email, 'Código para tu cuenta de Waver');
const loginCode = (email: string) => lastCode(email, 'Código para entrar a Waver');

/** Activa el código por mail y devuelve los códigos de recuperación. */
async function enableEmail(agent: Agent, email: string) {
  tick();
  expect((await agent.post('/api/v1/me/mfa/email/start').send({ password })).status).toBe(202);
  const res = await agent
    .post('/api/v1/me/mfa/email/enable')
    .send({ code: await setupCode(email) });
  expect(res.status).toBe(200);
  return (res.body as { recoveryCodes: string[] }).recoveryCodes;
}

async function passwordStep(email: string, agent = request.agent(app)) {
  tick();
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return { agent, res };
}

describe('segundo factor por mail', () => {
  it('activar pide la contraseña y el código del mail; queda como método y avisa', async () => {
    const { email, agent } = await person();
    tick();
    const wrongPassword = await agent
      .post('/api/v1/me/mfa/email/start')
      .send({ password: 'otra clave cualquiera' });
    expect(wrongPassword.status).toBe(422);
    expect((await agent.post('/api/v1/me/mfa/email/enable').send({ code: '000000' })).status).toBe(
      422,
    );

    const recoveryCodes = await enableEmail(agent, email);
    expect(recoveryCodes).toHaveLength(10);
    expect((await agent.get('/api/v1/me')).body).toMatchObject({
      user: { mfaEnabled: true, mfaMethod: 'email' },
    });
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({
      enabled: true,
      method: 'email',
      emailAllowed: true,
    });
    await queue.drain();
    const notice = mails.sent.findLast(
      (m) => m.to === email && m.subject === 'Activaste el segundo factor en Waver',
    );
    expect(notice?.text).toContain('te vamos a mandar un código a este mail');

    // En la base solo está el hash; el código del mail no aparece en el asunto.
    const rows = await db.selectFrom('mfa_email_codes').selectAll().execute();
    expect(JSON.stringify(rows)).not.toMatch(/"\d{6}"/);
    expect(mails.sent.every((m) => !/\d{6}/.test(m.subject))).toBe(true);
  });

  it('al entrar llega el código al mail y con él se entra, una sola vez', async () => {
    const { email, agent: first } = await person();
    await enableEmail(first, email);
    const { agent, res } = await passwordStep(email);
    expect(res.body).toEqual({ mfaRequired: true, method: 'email' });
    expect((await agent.get('/api/v1/me')).status).toBe(401);

    const code = await loginCode(email);
    const wrong = code === '000000' ? '000001' : '000000';
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code: wrong })).status).toBe(401);
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(200);
    expect((await agent.get('/api/v1/me')).status).toBe(200);

    // El mismo código no sirve en otro login.
    const { agent: again } = await passwordStep(email);
    await queue.drain();
    expect((await again.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(401);
  });

  it('el código de configurar no sirve para entrar', async () => {
    const { email, agent: first } = await person();
    await enableEmail(first, email);
    tick();
    expect((await first.post('/api/v1/me/mfa/email/code').send({})).status).toBe(202);
    const accountCode = await setupCode(email);
    const { agent } = await passwordStep(email);
    await queue.drain();
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code: accountCode })).status).toBe(
      401,
    );
  });

  it('reenviar manda otro código (el anterior deja de servir) y respeta el límite', async () => {
    const { email, agent: first } = await person();
    await enableEmail(first, email);
    const { agent } = await passwordStep(email);
    const firstCode = await loginCode(email);

    // Antes del minuto, no.
    const early = await agent.post('/api/v1/auth/login/mfa/resend');
    expect(early.status).toBe(429);
    expect(early.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });

    tick();
    expect((await agent.post('/api/v1/auth/login/mfa/resend')).status).toBe(202);
    const secondCode = await loginCode(email);
    if (secondCode !== firstCode) {
      expect((await agent.post('/api/v1/auth/login/mfa').send({ code: firstCode })).status).toBe(
        401,
      );
    }
    // Ya van 2 envíos en la hora (el del login y este); 3 más y se corta.
    for (let i = 0; i < 3; i++) {
      tick();
      expect((await agent.post('/api/v1/auth/login/mfa/resend')).status).toBe(202);
    }
    // El desafío vive 5 minutos: otro login (no manda código, ya van 5) y el reenvío se corta.
    const { agent: later } = await passwordStep(email);
    expect((await later.post('/api/v1/auth/login/mfa/resend')).status).toBe(429);
    await queue.drain();

    // Sin desafío no hay reenvío.
    expect((await request(app).post('/api/v1/auth/login/mfa/resend')).status).toBe(400);
  });

  it('después de 5 intentos el código deja de servir', async () => {
    const { email, agent: first } = await person();
    await enableEmail(first, email);
    const { agent } = await passwordStep(email);
    const code = await loginCode(email);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++) {
      expect((await agent.post('/api/v1/auth/login/mfa').send({ code: wrong })).status).toBe(401);
    }
    // Otro desafío antes del minuto: no sale un código nuevo, sigue el mismo (con 4 intentos).
    const second = request.agent(app);
    expect((await second.post('/api/v1/auth/login').send({ email, password })).status).toBe(200);
    expect((await second.post('/api/v1/auth/login/mfa').send({ code: wrong })).status).toBe(401);
    expect((await second.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(401);
  });

  it('un código vencido no sirve', async () => {
    const { email, agent: first } = await person();
    await enableEmail(first, email);
    const { agent } = await passwordStep(email);
    const code = await loginCode(email);
    await db
      .updateTable('mfa_email_codes')
      .set({ expires_at: new Date(clock - 1000) })
      .where('purpose', '=', 'login')
      .where('code_hash', 'is not', null)
      .where('user_id', 'in', db.selectFrom('users').select('id').where('email', '=', email))
      .execute();
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code })).status).toBe(401);
  });

  it('un código de recuperación también entra', async () => {
    const { email, agent: first } = await person();
    const [recovery] = await enableEmail(first, email);
    const { agent } = await passwordStep(email);
    expect((await agent.post('/api/v1/auth/login/mfa').send({ code: recovery })).status).toBe(200);
  });

  it('pasar de la app al mail y volver pide verificar el método nuevo', async () => {
    const { email, agent } = await person();
    const setup = await agent.post('/api/v1/me/mfa/setup').send({ password });
    const { secret } = setup.body as { secret: string };
    tick(30_000);
    const totpOk = await agent
      .post('/api/v1/me/mfa/enable')
      .send({ code: totpCode(secret, stepAt(now())) });
    expect(totpOk.status).toBe(200);

    // Con la app activa, pedir el mail no la apaga hasta confirmar el código.
    tick();
    expect((await agent.post('/api/v1/me/mfa/email/start').send({ password })).status).toBe(202);
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ method: 'totp' });
    const code = await setupCode(email);
    expect((await agent.post('/api/v1/me/mfa/email/enable').send({ code })).status).toBe(200);
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ method: 'email' });
    await queue.drain();
    expect(
      mails.sent.some(
        (m) => m.to === email && m.subject === 'Cambiaste el segundo factor en Waver',
      ),
    ).toBe(true);

    // La app ya no sirve para entrar.
    const { agent: login } = await passwordStep(email);
    tick(30_000);
    expect(
      (await login.post('/api/v1/auth/login/mfa').send({ code: totpCode(secret, stepAt(now())) }))
        .status,
    ).toBe(401);

    // Y de vuelta a la app.
    const back = await agent.post('/api/v1/me/mfa/setup').send({ password });
    const { secret: newSecret } = back.body as { secret: string };
    tick(30_000);
    expect(
      (await agent.post('/api/v1/me/mfa/enable').send({ code: totpCode(newSecret, stepAt(now())) }))
        .status,
    ).toBe(200);
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ method: 'totp' });
  });

  it('desactivar y regenerar piden un código del mail', async () => {
    const { email, agent } = await person();
    await enableEmail(agent, email);
    tick();
    expect((await agent.post('/api/v1/me/mfa/email/code').send({})).status).toBe(202);
    const regenerated = await agent
      .post('/api/v1/me/mfa/recovery-codes')
      .send({ code: await setupCode(email) });
    expect(regenerated.status).toBe(200);

    tick();
    expect((await agent.post('/api/v1/me/mfa/email/code').send({})).status).toBe(202);
    const code = await setupCode(email);
    expect(
      (
        await agent
          .post('/api/v1/me/mfa/disable')
          .send({ password, code: '000000' === code ? '000001' : '000000' })
      ).status,
    ).toBe(422);
    expect((await agent.post('/api/v1/me/mfa/disable').send({ password, code })).status).toBe(204);
    expect((await agent.get('/api/v1/me')).body).toMatchObject({
      user: { mfaEnabled: false, mfaMethod: null },
    });
    const { res } = await passwordStep(email);
    expect(res.body).toMatchObject({ user: { mfaEnabled: false } });
  });

  it('un administrador de negocio con el mail entra al panel del negocio', async () => {
    const { email, agent } = await person();
    const created = await agent.post('/api/v1/businesses').send({
      name: 'Negocio MFA mail',
      slug: `mfa-mail-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Cordoba',
    });
    expect(created.status).toBe(201);
    const id = (created.body as { business: { id: string } }).business.id;
    expect((await agent.get(`/api/v1/businesses/${id}`)).status).toBe(403);
    await enableEmail(agent, email);
    expect((await agent.get(`/api/v1/businesses/${id}`)).status).toBe(200);
  });

  it('quien administra la plataforma no puede elegir el mail; con la app entra', async () => {
    const { agent } = await person(adminEmail);
    expect((await agent.get('/api/v1/me/mfa')).body).toMatchObject({ emailAllowed: false });
    tick();
    const start = await agent.post('/api/v1/me/mfa/email/start').send({ password });
    expect(start.status).toBe(403);
    expect(start.body).toMatchObject({ error: { code: 'MFA_APP_REQUIRED' } });
    expect((await agent.get('/api/v1/platform/summary')).body).toMatchObject({
      error: { code: 'MFA_REQUIRED' },
    });

    // Si igual tuviera el mail (activado antes de estar en la lista), el panel pide la app.
    await db
      .updateTable('users')
      .set({ email_mfa_enabled_at: new Date() })
      .where('email', '=', adminEmail)
      .execute();
    const blocked = await agent.get('/api/v1/platform/summary');
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: { code: 'MFA_APP_REQUIRED' } });
  });
});
