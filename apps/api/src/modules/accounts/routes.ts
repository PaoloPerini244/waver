import {
  deleteMeInputSchema,
  forgotPasswordInputSchema,
  loginInputSchema,
  loginMfaInputSchema,
  mfaCodeInputSchema,
  mfaDisableInputSchema,
  mfaSetupInputSchema,
  registerInputSchema,
  resendVerificationInputSchema,
  resetPasswordInputSchema,
  updateMeInputSchema,
  verifyEmailInputSchema,
  type Me,
  type Membership,
  type MfaChallenge,
  type MfaStatus,
} from '@waver/shared';
import {
  Router,
  type CookieOptions,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import type { z } from 'zod';
import { readCookie } from '../../http/cookies.ts';
import { AppError } from '../../http/errors.ts';
import {
  byBodyEmail,
  byBodyEmailAndIp,
  byIp,
  createFailureDelay,
  rateLimit,
  type LimitStore,
  type RateLimitRule,
} from '../../http/rate-limit.ts';
import type { PrivacyService } from '../privacy/service.ts';
import {
  SESSION_TTL_MS,
  type AccountsService,
  type Authenticated,
  type OpenedSession,
  type SignupHook,
} from './service.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DEVICE_COOKIE_TTL_MS = 365 * 24 * HOUR;
const CHALLENGE_COOKIE_TTL_MS = 5 * MINUTE;

/** Límites de 🔗 API › Límites de pedidos. */
export const defaultAuthLimits = {
  loginPerIp: { limit: 5, windowMs: MINUTE },
  // Por cuenta + IP: quien prueba contraseñas desde otra IP no bloquea al dueño.
  loginPerAccountIp: { limit: 10, windowMs: HOUR },
  // Demora progresiva por cuenta (desde cualquier IP) tras 3 fallos seguidos.
  loginDelay: { limit: 3, windowMs: 15 * MINUTE },
  // Contra llenar de mails una casilla ajena (registro y recuperar clave mandan mails).
  mailsPerAccount: { limit: 10, windowMs: HOUR },
  registerPerIp: { limit: 5, windowMs: HOUR },
  linkPerIp: { limit: 10, windowMs: MINUTE },
  // «Revisá tu mail» pregunta cada 3 s si ya se confirmó.
  signupWaitPerIp: { limit: 60, windowMs: MINUTE },
  resendPerUser: { limit: 3, windowMs: HOUR },
  // Reenvío sin sesión: por IP y por mail (además de mailsPerAccount).
  resendPerIp: { limit: 10, windowMs: HOUR },
  resendPerEmail: { limit: 3, windowMs: HOUR },
  // Activar, desactivar y regenerar códigos: contra probar códigos con una sesión robada.
  mfaPerUser: { limit: 10, windowMs: HOUR },
  // «Reenviar» el código por mail, por IP (por cuenta lo limita la tabla: 1 por minuto, 5 por hora).
  mfaResendPerIp: { limit: 10, windowMs: HOUR },
} satisfies Record<string, RateLimitRule>;
export type AuthLimits = typeof defaultAuthLimits;

/**
 * Límites amplios para los tests (integración y E2E, con `NODE_ENV=test`): muchas cuentas desde
 * la misma IP. Una APP_URL https no puede correr en modo test (ver `config.ts`).
 */
export const relaxedAuthLimits = Object.fromEntries(
  Object.keys(defaultAuthLimits).map((key) => [key, { limit: 1000, windowMs: MINUTE }]),
) as AuthLimits;

/**
 * Nombre de la cookie de sesión. Con https lleva el prefijo `__Host-`: el navegador solo la acepta
 * con `Secure`, `Path=/` y sin `Domain`, así un subdominio no puede pisarla ni leerla.
 */
export const sessionCookieName = (appUrl: string) =>
  new URL(appUrl).protocol === 'https:' ? '__Host-sid' : 'sid';

/** Cookie que recuerda el dispositivo, para avisar de inicios de sesión desde uno nuevo. */
const deviceCookieName = (appUrl: string) =>
  new URL(appUrl).protocol === 'https:' ? '__Host-did' : 'did';

/** Cookie de la ventana que creó la cuenta, para seguir sola cuando se confirme el mail. */
const signupCookieName = (appUrl: string) =>
  new URL(appUrl).protocol === 'https:' ? '__Host-signup' : 'signup';
const SIGNUP_COOKIE_TTL_MS = 24 * HOUR;

/** Cookie del desafío entre la contraseña y el código del segundo factor. */
const challengeCookieName = (appUrl: string) =>
  new URL(appUrl).protocol === 'https:' ? '__Host-mfa' : 'mfa';

export interface AccountRoutesDeps {
  accounts: AccountsService;
  privacy: PrivacyService;
  appUrl: string;
  limits?: AuthLimits | undefined;
  limitStore: LimitStore;
  requireAuth: RequestHandler;
  /** Negocios de la persona para `/me` (los da el módulo businesses). */
  membershipsOf: (userId: string) => Promise<Membership[]>;
  /** Está en `PLATFORM_ADMINS`: `/me` lo avisa y el segundo factor pasa a ser obligatorio. */
  isPlatformAdmin?: (email: string) => boolean;
  /** Antes de crear la cuenta: exige la invitación (código o invitación del equipo). */
  /** Frena el registro sin invitación; puede devolver qué hacer con la cuenta nueva. */
  checkSignup?: (
    req: Request,
    input: z.output<typeof registerInputSchema>,
  ) => Promise<SignupHook | undefined>;
}

const appRequired = () =>
  new AppError(
    403,
    'MFA_APP_REQUIRED',
    'Administrás la plataforma: el segundo factor tiene que ser con la app autenticadora.',
  );

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function sessionCookieOptions(appUrl: string): CookieOptions {
  return {
    httpOnly: true,
    secure: new URL(appUrl).protocol === 'https:',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS,
  };
}

/** Exige sesión: deja el usuario en `res.locals.auth` (ver `authOf`) y renueva la cookie. */
export function createRequireAuth(accounts: AccountsService, appUrl: string): RequestHandler {
  const cookieOptions = sessionCookieOptions(appUrl);
  const cookieName = sessionCookieName(appUrl);
  return async (req, res, next) => {
    const token = readCookie(req.headers.cookie, cookieName);
    const auth = token ? await accounts.authenticate(token) : null;
    if (!token || !auth) throw new AppError(401, 'UNAUTHENTICATED', 'Tenés que iniciar sesión');
    if (auth.renewed) res.cookie(cookieName, token, cookieOptions);
    res.locals.auth = { ...auth, token };
    next();
  };
}

/** Usuario de la sesión: solo existe en rutas detrás de `requireAuth`. */
export function authOf(res: Response): Authenticated & { token: string } {
  return res.locals.auth as Authenticated & { token: string };
}

export function accountRoutes({
  accounts,
  privacy,
  appUrl,
  limits = defaultAuthLimits,
  limitStore,
  requireAuth,
  membershipsOf,
  isPlatformAdmin = () => false,
  checkSignup,
}: AccountRoutesDeps): Router {
  const router = Router();
  const loginDelay = createFailureDelay(limits.loginDelay, limitStore);
  const cookieOptions = sessionCookieOptions(appUrl);
  const cookieName = sessionCookieName(appUrl);
  const deviceCookie = deviceCookieName(appUrl);
  const challengeCookie = challengeCookieName(appUrl);
  const signupCookie = signupCookieName(appUrl);
  const clear = (res: Response, name: string) =>
    res.clearCookie(name, { ...cookieOptions, maxAge: undefined });
  const setSession = (res: Response, session: OpenedSession) => {
    res.cookie(cookieName, session.token, cookieOptions);
    res.cookie(deviceCookie, session.deviceToken, {
      ...cookieOptions,
      maxAge: DEVICE_COOKIE_TTL_MS,
    });
  };
  const meta = (req: Request) => ({
    ip: req.ip,
    userAgent: req.get('user-agent'),
    deviceToken: readCookie(req.headers.cookie, deviceCookie),
  });
  const mfaPerUser = rateLimit('mfaPerUser', limits.mfaPerUser, (_req, res) => authOf(res).user.id);
  const meOf = async (user: Me['user']): Promise<Me> => ({
    user,
    businesses: await membershipsOf(user.id),
    ...(isPlatformAdmin(user.email) && { platformAdmin: true as const }),
  });
  /**
   * Administra la plataforma, o algún negocio sin ser de la demo: el segundo factor es
   * obligatorio.
   */
  const mfaRequired = async (auth: Authenticated) =>
    isPlatformAdmin(auth.user.email) ||
    (!auth.mfaExempt &&
      (await membershipsOf(auth.user.id)).some((membership) => membership.role === 'ADMIN'));

  // Nada de lo que tiene sesión se guarda en cachés.
  router.use(['/auth', '/me'], (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.post(
    '/auth/register',
    rateLimit('registerPerIp', limits.registerPerIp, byIp),
    rateLimit('mailsPerAccount', limits.mailsPerAccount, byBodyEmail),
    async (req, res) => {
      const input = registerInputSchema.parse(req.body);
      const afterCreate = await checkSignup?.(req, input);
      const { wait } = await accounts.register(input, { afterCreate });
      // Siempre igual: no revela si el mail ya tenía cuenta (el mail le avisa al dueño).
      res.cookie(signupCookie, wait, { ...cookieOptions, maxAge: SIGNUP_COOKIE_TTL_MS });
      res.sendStatus(202);
    },
  );

  // «Revisá tu mail» pregunta cada tanto: cuando el mail se confirma (en cualquier dispositivo),
  // esta ventana entra sola. Mientras tanto, 204.
  router.post(
    '/auth/register/continue',
    rateLimit('signupWaitPerIp', limits.signupWaitPerIp, byIp),
    async (req, res) => {
      const wait = readCookie(req.headers.cookie, signupCookie);
      const session = wait ? await accounts.resumeSignup(wait, meta(req)) : null;
      if (!session) {
        res.sendStatus(204);
        return;
      }
      clear(res, signupCookie);
      setSession(res, session);
      res.json(await meOf(session.user));
    },
  );

  router.post(
    '/auth/verify-email',
    rateLimit('linkPerIp', limits.linkPerIp, byIp),
    async (req, res) => {
      const input = verifyEmailInputSchema.parse(req.body);
      const session = await accounts.verifyEmail(input.token, meta(req));
      setSession(res, session);
      res.json(await meOf(session.user));
    },
  );

  router.post(
    '/auth/resend-verification',
    requireAuth,
    rateLimit('resendPerUser', limits.resendPerUser, (_req, res) => authOf(res).user.id),
    async (_req, res) => {
      await accounts.resendVerification(authOf(res).user);
      res.sendStatus(204);
    },
  );

  // Sin sesión, desde «Revisá tu mail» o «Entrar»: siempre 202, no revela si la cuenta existe.
  router.post(
    '/auth/resend-verification-public',
    rateLimit('resendPerIp', limits.resendPerIp, byIp),
    rateLimit('resendPerEmail', limits.resendPerEmail, byBodyEmail),
    rateLimit('mailsPerAccount', limits.mailsPerAccount, byBodyEmail),
    async (req, res) => {
      const { email } = resendVerificationInputSchema.parse(req.body);
      await accounts.resendVerificationByEmail(email);
      res.sendStatus(202);
    },
  );

  router.post(
    '/auth/login',
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    rateLimit('loginPerAccountIp', limits.loginPerAccountIp, byBodyEmailAndIp),
    async (req, res) => {
      const input = loginInputSchema.parse(req.body);
      const wait = await loginDelay.delayFor(input.email);
      if (wait > 0) await sleep(wait);
      const result = await accounts.login(input, meta(req)).catch(async (err: unknown) => {
        if (err instanceof AppError && err.status === 401) await loginDelay.fail(input.email);
        throw err;
      });
      await loginDelay.reset(input.email);
      if (result.kind === 'mfa') {
        res.cookie(challengeCookie, result.challenge, {
          ...cookieOptions,
          maxAge: CHALLENGE_COOKIE_TTL_MS,
        });
        const body: MfaChallenge = { mfaRequired: true, method: result.method };
        res.json(body);
        return;
      }
      setSession(res, result);
      res.json(await meOf(result.user));
    },
  );

  // Segundo paso: el desafío va en su cookie; la demora progresiva es por cuenta.
  router.post(
    '/auth/login/mfa',
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    async (req, res) => {
      const { code } = loginMfaInputSchema.parse(req.body);
      const challenge = readCookie(req.headers.cookie, challengeCookie);
      const userId = challenge ? await accounts.challengeUser(challenge) : undefined;
      if (!challenge || !userId) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Pasó mucho tiempo o hubo muchos intentos. Volvé a entrar.',
        );
      }
      const delayKey = `mfa|${userId}`;
      const wait = await loginDelay.delayFor(delayKey);
      if (wait > 0) await sleep(wait);
      const session = await accounts
        .loginMfa(challenge, code, meta(req))
        .catch(async (err: unknown) => {
          if (err instanceof AppError && err.status === 401) await loginDelay.fail(delayKey);
          throw err;
        });
      await loginDelay.reset(delayKey);
      clear(res, challengeCookie);
      setSession(res, session);
      res.json(await meOf(session.user));
    },
  );

  // «Reenviar» desde la pantalla del código por mail: otro código con el mismo desafío.
  router.post(
    '/auth/login/mfa/resend',
    rateLimit('mfaResendPerIp', limits.mfaResendPerIp, byIp),
    async (req, res) => {
      const challenge = readCookie(req.headers.cookie, challengeCookie);
      if (!challenge) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Pasó mucho tiempo o hubo muchos intentos. Volvé a entrar.',
        );
      }
      await accounts.resendLoginCode(challenge);
      res.sendStatus(202);
    },
  );

  router.post('/auth/logout', async (req, res) => {
    const token = readCookie(req.headers.cookie, cookieName);
    if (token) await accounts.logout(token);
    res.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined });
    res.sendStatus(204);
  });

  router.post(
    '/auth/forgot-password',
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    rateLimit('mailsPerAccount', limits.mailsPerAccount, byBodyEmail),
    async (req, res) => {
      const input = forgotPasswordInputSchema.parse(req.body);
      await accounts.forgotPassword(input);
      res.sendStatus(202);
    },
  );

  router.post(
    '/auth/reset-password',
    rateLimit('linkPerIp', limits.linkPerIp, byIp),
    async (req, res) => {
      const input = resetPasswordInputSchema.parse(req.body);
      await accounts.resetPassword(input);
      res.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined });
      res.sendStatus(204);
    },
  );

  router.get('/me', requireAuth, async (_req, res) => {
    res.json(await meOf(authOf(res).user));
  });

  router.patch('/me', requireAuth, async (req, res) => {
    const changes = updateMeInputSchema.parse(req.body);
    res.json(await meOf(await accounts.updateMe(authOf(res).user.id, changes)));
  });

  router.get('/me/mfa', requireAuth, async (_req, res) => {
    const auth = authOf(res);
    const status = await accounts.mfaStatus(auth.user.id);
    const body: MfaStatus = {
      ...status,
      required: await mfaRequired(auth),
      emailAllowed: !isPlatformAdmin(auth.user.email),
    };
    res.json(body);
  });

  router.post(
    '/me/mfa/setup',
    requireAuth,
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    mfaPerUser,
    async (req, res) => {
      const { password } = mfaSetupInputSchema.parse(req.body);
      res.json(await accounts.setupMfa(authOf(res).user, password));
    },
  );

  router.post('/me/mfa/enable', requireAuth, mfaPerUser, async (req, res) => {
    const { code } = mfaCodeInputSchema.parse(req.body);
    const { user, token } = authOf(res);
    res.json({ recoveryCodes: await accounts.enableMfa(user, code, token) });
  });

  // Código por mail. La plataforma solo acepta la app: ahí no se puede elegir el mail.
  router.post(
    '/me/mfa/email/start',
    requireAuth,
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    mfaPerUser,
    async (req, res) => {
      const { password } = mfaSetupInputSchema.parse(req.body);
      const { user } = authOf(res);
      if (isPlatformAdmin(user.email)) {
        throw appRequired();
      }
      await accounts.startEmailMfa(user, password);
      res.sendStatus(202);
    },
  );

  router.post('/me/mfa/email/enable', requireAuth, mfaPerUser, async (req, res) => {
    const { code } = mfaCodeInputSchema.parse(req.body);
    const { user, token } = authOf(res);
    if (isPlatformAdmin(user.email)) {
      throw appRequired();
    }
    res.json({ recoveryCodes: await accounts.enableEmailMfa(user, code, token) });
  });

  // Con el mail activo, un código para desactivar o regenerar los de recuperación.
  router.post('/me/mfa/email/code', requireAuth, mfaPerUser, async (_req, res) => {
    await accounts.sendAccountCode(authOf(res).user);
    res.sendStatus(202);
  });

  router.post(
    '/me/mfa/disable',
    requireAuth,
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    mfaPerUser,
    async (req, res) => {
      const input = mfaDisableInputSchema.parse(req.body);
      const auth = authOf(res);
      if (await mfaRequired(auth)) {
        throw new AppError(
          409,
          'CONFLICT',
          'Administrás un negocio: el segundo factor es obligatorio y no se puede desactivar.',
        );
      }
      await accounts.disableMfa(auth.user, input);
      res.sendStatus(204);
    },
  );

  router.post('/me/mfa/recovery-codes', requireAuth, mfaPerUser, async (req, res) => {
    const { code } = mfaCodeInputSchema.parse(req.body);
    res.json({ recoveryCodes: await accounts.regenerateRecoveryCodes(authOf(res).user, code) });
  });

  router.get('/me/export', requireAuth, async (_req, res) => {
    const data = await privacy.exportData(authOf(res).user.id);
    res.attachment('waver-mis-datos.json').json(data);
  });

  // Pide la contraseña: mismo límite que el login, contra probar contraseñas con una sesión robada.
  router.delete(
    '/me',
    requireAuth,
    rateLimit('loginPerIp', limits.loginPerIp, byIp),
    async (req, res) => {
      const { password } = deleteMeInputSchema.parse(req.body);
      await privacy.deleteAccount(authOf(res).user.id, password);
      res.clearCookie(cookieName, { ...cookieOptions, maxAge: undefined });
      res.sendStatus(204);
    },
  );

  return router;
}
