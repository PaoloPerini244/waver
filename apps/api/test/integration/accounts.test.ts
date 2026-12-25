import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import type { AuthLimits } from '../../src/modules/accounts/routes.ts';
import { createMemoryMailSender } from '../../src/modules/notifications/mail.ts';
import { createJobQueue, type JobQueue } from '../../src/modules/notifications/queue.ts';
import { buildTestApp, logger, relaxedLimits } from './harness.ts';

// Corre en GitHub Actions contra el Postgres temporal del job (nunca contra Neon).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');

const db = createDatabase(url, { max: 4 });
const mails = createMemoryMailSender();
const leakedPassword = 'contraseña filtrada';
let queue: JobQueue;

function buildApp(authLimits: AuthLimits = relaxedLimits) {
  return buildTestApp({
    db,
    queue,
    mails,
    authLimits,
    isPasswordPwned: (password) => Promise.resolve(password === leakedPassword),
  });
}

let app: ReturnType<typeof buildApp>['app'];

beforeAll(async () => {
  queue = await createJobQueue(url, logger);
  const built = buildApp();
  for (const [name, handler] of Object.entries(built.jobHandlers)) {
    await queue.register(name, handler);
  }
  app = built.app;
});

afterAll(async () => {
  await queue.stop();
  await db.destroy();
});

const newEmail = () => `persona-${randomUUID()}@example.com`;
const password = 'una clave bien larga';

/** Espera a que la cola mande los mails y devuelve el token del último enlace a ese mail. */
async function linkTokenSentTo(email: string, path: string) {
  await queue.drain();
  const mail = mails.sent.findLast((m) => m.to === email && m.text.includes(path));
  if (!mail) throw new Error(`No llegó el mail con ${path} a ${email}`);
  const token = /token=([\w-]+)/.exec(mail.text)?.[1];
  if (!token) throw new Error('El mail no trae el token');
  return token;
}

/** Pide crear la cuenta: siempre 202, sin sesión. */
async function signUp(email: string, name = 'Ana') {
  const res = await request(app).post('/api/v1/auth/register').send({ name, email, password });
  expect(res.status).toBe(202);
  // Sin sesión: solo la cookie que deja seguir a esta ventana cuando se confirme el mail.
  expect(String(res.headers['set-cookie'])).not.toMatch(/sid=/);
  expect(String(res.headers['set-cookie'])).toMatch(/signup=.*HttpOnly/i);
  return res;
}

/** Cuenta con el mail confirmado y la sesión abierta en `agent` (la abre el enlace del mail). */
async function register(email = newEmail()) {
  await signUp(email);
  const agent = request.agent(app);
  const token = await linkTokenSentTo(email, '/verificar-mail');
  const res = await agent.post('/api/v1/auth/verify-email').send({ token });
  expect(res.status).toBe(200);
  return { agent, email, res };
}

describe('registro y verificación de mail', () => {
  it('crea la cuenta sin sesión y el enlace del mail la confirma y abre la sesión', async () => {
    const email = newEmail();
    await signUp(email);
    expect((await request(app).post('/api/v1/auth/login').send({ email, password })).status).toBe(
      401,
    );

    const agent = request.agent(app);
    const token = await linkTokenSentTo(email, '/verificar-mail');
    const res = await agent.post('/api/v1/auth/verify-email').send({ token });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email, name: 'Ana', emailVerified: true });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect((await agent.get('/api/v1/me')).body.user.emailVerified).toBe(true);

    // El enlace sirve una sola vez.
    const again = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(again.status).toBe(400);
  });

  it('no revela si el mail ya tiene cuenta: responde igual y le avisa al dueño', async () => {
    const { email } = await register();
    const before = mails.sent.length;
    const res = await signUp(email.toUpperCase(), 'Otra');
    expect(res.body).toEqual({});
    await queue.drain();
    const notice = mails.sent.slice(before).find((m) => m.to === email);
    expect(notice?.subject).toBe('Ya tenés cuenta en Waver');
    // La contraseña de la cuenta sigue siendo la del dueño.
    expect(
      (await request(app).post('/api/v1/auth/login').send({ email, password: 'otra' })).status,
    ).not.toBe(200);
    expect((await request(app).post('/api/v1/auth/login').send({ email, password })).status).toBe(
      200,
    );
  });

  it('rechaza contraseñas cortas y filtradas', async () => {
    const short = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Ana', email: newEmail(), password: 'corta' });
    expect(short.status).toBe(422);

    const leaked = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Ana', email: newEmail(), password: leakedPassword });
    expect(leaked.status).toBe(422);
    expect(leaked.body.error.details[0].path).toEqual(['password']);
  });

  it('la ventana que creó la cuenta sigue sola cuando el mail se confirma en otro dispositivo', async () => {
    const email = newEmail();
    const pc = request.agent(app);
    expect(
      (await pc.post('/api/v1/auth/register').send({ name: 'Ana', email, password })).status,
    ).toBe(202);
    // Mientras no se confirma, la ventana espera.
    expect((await pc.post('/api/v1/auth/register/continue')).status).toBe(204);

    const phone = request.agent(app);
    const token = await linkTokenSentTo(email, '/verificar-mail');
    expect((await phone.post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);

    const res = await pc.post('/api/v1/auth/register/continue');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email, emailVerified: true });
    expect(String(res.headers['set-cookie'])).toMatch(/sid=/);
    expect((await pc.get('/api/v1/me')).status).toBe(200);
    // Sirve una sola vez, y sin la cookie de esa ventana no se entra.
    expect((await pc.post('/api/v1/auth/register/continue')).status).toBe(204);
    expect((await request(app).post('/api/v1/auth/register/continue')).status).toBe(204);
  });

  it('registrarse con un mail ajeno no deja entrar a esa ventana cuando el dueño confirma', async () => {
    const email = newEmail();
    const owner = request.agent(app);
    await owner.post('/api/v1/auth/register').send({ name: 'Ana', email, password });
    const intruder = request.agent(app);
    const again = await intruder
      .post('/api/v1/auth/register')
      .send({ name: 'Otra', email, password: 'otra clave bastante larga' });
    // Misma respuesta que una cuenta nueva.
    expect(again.status).toBe(202);
    expect(String(again.headers['set-cookie'])).toMatch(/signup=/);

    const token = await linkTokenSentTo(email, '/verificar-mail');
    expect((await request(app).post('/api/v1/auth/verify-email').send({ token })).status).toBe(200);
    expect((await intruder.post('/api/v1/auth/register/continue')).status).toBe(204);
    expect((await owner.post('/api/v1/auth/register/continue')).status).toBe(200);
  });

  it('registrarse otra vez sin haber confirmado manda un enlace nuevo y vence el anterior', async () => {
    const email = newEmail();
    await signUp(email);
    const first = await linkTokenSentTo(email, '/verificar-mail');
    await signUp(email);
    const second = await linkTokenSentTo(email, '/verificar-mail');
    expect(second).not.toBe(first);
    expect(
      (await request(app).post('/api/v1/auth/verify-email').send({ token: first })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/v1/auth/verify-email').send({ token: second })).status,
    ).toBe(200);
  });
});

describe('entrar y salir', () => {
  it('entra con la contraseña correcta, sale y la sesión deja de servir', async () => {
    const { email } = await register();
    const wrong = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'otra clave larga' });
    expect(wrong.status).toBe(401);
    const unknown = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: newEmail(), password });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);

    const agent = request.agent(app);
    const login = await agent
      .post('/api/v1/auth/login')
      .send({ email: email.toUpperCase(), password });
    expect(login.status).toBe(200);
    expect(login.body.user.email).toBe(email);
    expect((await agent.get('/api/v1/me')).status).toBe(200);

    expect((await agent.post('/api/v1/auth/logout')).status).toBe(204);
    expect((await agent.get('/api/v1/me')).status).toBe(401);
  });

  it('sin sesión, /me responde 401', async () => {
    const res = await request(app).get('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('edita nombre y teléfono', async () => {
    const { agent } = await register();
    const res = await agent
      .patch('/api/v1/me')
      .send({ name: 'Ana María', phone: '+54 351 555-1234' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ name: 'Ana María', phone: '+54 351 555-1234' });
  });

  it('frena un pedido que viene de otro sitio', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://malo.example')
      .send({ email: newEmail(), password });
    expect(res.status).toBe(403);
  });

  it('limita los intentos por cuenta e IP sin dejar afuera al dueño desde otra IP', async () => {
    const limited = buildTestApp({
      db,
      queue,
      mails,
      proxySecret: 'secreto-del-proxy',
      authLimits: { ...relaxedLimits, loginPerAccountIp: { limit: 2, windowMs: 60_000 } },
    }).app;
    const { email } = await register();
    const from = (ip: string, pass: string) =>
      request(limited)
        .post('/api/v1/auth/login')
        .set('X-Proxy-Secret', 'secreto-del-proxy')
        .set('X-Client-IP', ip)
        .send({ email, password: pass });
    expect((await from('203.0.113.9', 'no es la clave')).status).toBe(401);
    expect((await from('203.0.113.9', 'no es la clave')).status).toBe(401);
    const blocked = await from('203.0.113.9', password);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    // El dueño, desde su IP, entra igual.
    expect((await from('198.51.100.7', password)).status).toBe(200);
  });
});

describe('mails por cuenta', () => {
  it('limita los registros con el mismo mail (cada uno le manda un mail al dueño)', async () => {
    const limited = buildApp({
      ...relaxedLimits,
      mailsPerAccount: { limit: 2, windowMs: 60_000 },
    }).app;
    const email = newEmail();
    const attempt = () =>
      request(limited).post('/api/v1/auth/register').send({ name: 'Ana', email, password });
    expect((await attempt()).status).toBe(202);
    expect((await attempt()).status).toBe(202);
    expect((await attempt()).status).toBe(429);
  });
});

describe('reenviar la confirmación sin sesión', () => {
  const resend = (target: typeof app, email: string) =>
    request(target).post('/api/v1/auth/resend-verification-public').send({ email });
  const verifyMailsTo = (email: string) =>
    mails.sent.filter((m) => m.to === email && m.text.includes('/verificar-mail')).length;

  it('manda un enlace nuevo que confirma la cuenta', async () => {
    const email = newEmail();
    await signUp(email);
    await queue.drain();
    const before = verifyMailsTo(email);
    const res = await resend(app, email);
    expect(res.status).toBe(202);
    expect(res.headers['set-cookie']).toBeUndefined();
    const token = await linkTokenSentTo(email, '/verificar-mail');
    expect(verifyMailsTo(email)).toBe(before + 1);
    const verified = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(verified.status).toBe(200);
  });

  it('responde igual sin cuenta o con el mail ya confirmado, y no manda nada', async () => {
    const missing = newEmail();
    const { email: confirmed } = await register();
    await queue.drain();
    const before = mails.sent.length;
    const [a, b] = [await resend(app, missing), await resend(app, confirmed)];
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(a.body).toEqual(b.body);
    await queue.drain();
    expect(mails.sent.slice(before).some((m) => m.to === missing || m.to === confirmed)).toBe(
      false,
    );
  });

  it('limita los pedidos por mail', async () => {
    const limited = buildApp({
      ...relaxedLimits,
      resendPerEmail: { limit: 2, windowMs: 60_000 },
    }).app;
    const email = newEmail();
    expect((await resend(limited, email)).status).toBe(202);
    expect((await resend(limited, email)).status).toBe(202);
    expect((await resend(limited, email)).status).toBe(429);
  });

  it('rechaza un mail inválido', async () => {
    expect((await resend(app, 'no-es-un-mail')).status).toBe(422);
  });
});

describe('recuperar la contraseña', () => {
  it('cambia la contraseña con el enlace y cierra todas las sesiones', async () => {
    const { agent, email } = await register();

    const forgot = await request(app).post('/api/v1/auth/forgot-password').send({ email });
    expect(forgot.status).toBe(202);
    const token = await linkTokenSentTo(email, '/restablecer-clave');

    const newPassword = 'otra clave bien larga';
    const reset = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: newPassword });
    expect(reset.status).toBe(204);

    expect((await agent.get('/api/v1/me')).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/login').send({ email, password })).status).toBe(
      401,
    );
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: newPassword });
    expect(login.status).toBe(200);
    expect(login.body.user.emailVerified).toBe(true);

    const reuse = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'una tercera clave larga' });
    expect(reuse.status).toBe(400);
  });

  it('responde igual si la cuenta no existe y no manda mail', async () => {
    const email = newEmail();
    const before = mails.sent.length;
    const res = await request(app).post('/api/v1/auth/forgot-password').send({ email });
    expect(res.status).toBe(202);
    await queue.drain();
    expect(mails.sent.slice(before).some((m) => m.to === email)).toBe(false);
  });

  it('rechaza un enlace inventado', async () => {
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: 'a'.repeat(43), password: 'otra clave bien larga' });
    expect(res.status).toBe(400);
  });
});
