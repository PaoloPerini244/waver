import type {
  forgotPasswordInputSchema,
  loginInputSchema,
  registerInputSchema,
  resetPasswordInputSchema,
  User,
} from '@waver/shared';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Database, MfaEmailPurpose } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import type { MailSender } from '../notifications/mail.ts';
import type { JobQueue } from '../notifications/queue.ts';
import { recordPlatformEvent } from '../platform/events.ts';
import { describeDevice, networkOf } from './devices.ts';
import {
  EMAIL_CODE_MAX_ATTEMPTS,
  EMAIL_CODE_TTL_MS,
  hashEmailCode,
  newEmailCode,
  nextSend,
  sameHash,
} from './email-codes.ts';
import {
  alreadyRegisteredMail,
  mfaEmailCodeMail,
  resetPasswordMail,
  securityMail,
  verifyEmailMail,
  type MfaMethod,
  type SecurityEvent,
} from './emails.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import * as repo from './repository.ts';
import { hashToken, newToken } from './tokens.ts';
import {
  createSecretBox,
  matchTotp,
  newRecoveryCodes,
  newTotpSecret,
  normalizeRecoveryCode,
  otpauthUri,
} from './totp.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const SESSION_TTL_MS = 30 * DAY;
const SESSION_RENEW_AFTER_MS = DAY;
const VERIFY_EMAIL_TTL_MS = DAY;
const RESET_PASSWORD_TTL_MS = 15 * MINUTE;
/** Entre la contraseña y el código del segundo factor. */
const CHALLENGE_TTL_MS = 5 * MINUTE;
const CHALLENGE_MAX_ATTEMPTS = 5;
const MFA_SETUP_TTL_MS = 10 * MINUTE;
/** Un dispositivo o una red sin usar en 6 meses vuelve a avisar. */
const KNOWN_LOGIN_TTL_MS = 180 * DAY;

export const jobs = {
  verificationRequested: 'account.verification-requested',
  passwordResetRequested: 'account.password-reset-requested',
  registeredAgain: 'account.registered-again',
  verificationResendRequested: 'account.verification-resend-requested',
  securityNotice: 'account.security-notice',
  mfaEmailCode: 'account.mfa-email-code',
} as const;

const verificationJobSchema = z.object({ userId: z.string() });
const passwordResetJobSchema = z.object({ email: z.string() });
const mfaEmailCodeJobSchema = z.object({
  userId: z.string(),
  purpose: z.enum(['login', 'setup']),
});
const methodSchema = z.enum(['totp', 'email']);
const securityJobSchema = z.object({
  userId: z.string(),
  event: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('new_login'),
      at: z.coerce.date(),
      device: z.string(),
      ip: z.string(),
    }),
    z.object({ kind: z.literal('mfa_enabled'), method: methodSchema.optional() }),
    z.object({ kind: z.literal('mfa_method_changed'), method: methodSchema }),
    z.object({ kind: z.literal('mfa_disabled') }),
    z.object({ kind: z.literal('recovery_code_used'), left: z.number() }),
    z.object({ kind: z.literal('recovery_codes_regenerated') }),
  ]),
});

export interface AccountsDeps {
  db: Kysely<Database>;
  queue: JobQueue;
  mailSender: MailSender;
  logger: Logger;
  appUrl: string;
  /** Secreto para el HMAC de los tokens (`SESSION_SECRET`). */
  tokenSecret: string;
  /** Clave para cifrar los secretos TOTP (`MFA_KEY`; fuera de producción, `SESSION_SECRET`). */
  mfaKey: string;
  isPasswordPwned: (password: string) => Promise<boolean>;
  now?: () => Date;
}

/** Lo que se hace con la cuenta recién creada, dentro de su transacción. */
export type SignupHook = (trx: Kysely<Database>, userId: string) => Promise<void>;

export interface RequestMeta {
  ip: string | undefined;
  userAgent: string | undefined;
  /** Cookie del dispositivo (para el aviso de inicio de sesión nuevo). */
  deviceToken?: string | undefined;
}

/** Sesión abierta: la ruta pone la cookie de sesión y la del dispositivo. */
export interface OpenedSession {
  user: User;
  token: string;
  deviceToken: string;
}

export interface Authenticated {
  user: User;
  /** La sesión se extendió otros 30 días: hay que reenviar la cookie. */
  renewed: boolean;
  /** Cuenta de la demo: el segundo factor no es obligatorio aunque administre un negocio. */
  mfaExempt: boolean;
}

type UserRow = Awaited<ReturnType<typeof repo.findUserById>> & object;

function mfaMethodOf(row: {
  totp_enabled_at: Date | null;
  email_mfa_enabled_at: Date | null;
}): MfaMethod | null {
  if (row.totp_enabled_at) return 'totp';
  return row.email_mfa_enabled_at ? 'email' : null;
}

function toUser(row: UserRow): User {
  const method = mfaMethodOf(row);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    emailVerified: row.email_verified_at !== null,
    mfaEnabled: method !== null,
    mfaMethod: method,
  };
}

const invalidLink = () =>
  new AppError(400, 'BAD_REQUEST', 'El enlace no es válido o ya venció. Pedí uno nuevo.');

const wrongCode = () =>
  new AppError(422, 'VALIDATION_ERROR', 'El código no es correcto', [
    { path: ['code'], message: 'El código no es correcto' },
  ]);

const expiredChallenge = () =>
  new AppError(400, 'BAD_REQUEST', 'Pasó mucho tiempo o hubo muchos intentos. Volvé a entrar.');

const isUniqueViolation = (err: unknown) => (err as { code?: unknown }).code === '23505';

export type AccountsService = ReturnType<typeof createAccountsService>;

export function createAccountsService(deps: AccountsDeps) {
  const { db, queue, mailSender, appUrl, tokenSecret, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const hash = (token: string) => hashToken(token, tokenSecret);
  const box = createSecretBox(deps.mfaKey);
  // Con MFA_KEY y no con SESSION_SECRET: rotar el secreto de sesiones no borra los códigos.
  const hashRecovery = (code: string) =>
    hashToken(`recovery|${normalizeRecoveryCode(code)}`, deps.mfaKey);
  // Para que un mail inexistente tarde lo mismo que una contraseña equivocada.
  let dummyHash: Promise<string> | undefined;

  async function assertNotPwned(password: string) {
    if (await deps.isPasswordPwned(password)) {
      const message = 'Esa contraseña apareció en filtraciones conocidas. Elegí otra.';
      throw new AppError(422, 'VALIDATION_ERROR', message, [{ path: ['password'], message }]);
    }
  }

  async function startSession(trx: Kysely<Database>, userId: string, meta: RequestMeta) {
    const token = newToken();
    await repo.insertSession(trx, {
      token_hash: hash(token),
      user_id: userId,
      expires_at: new Date(now().getTime() + SESSION_TTL_MS),
      ip: meta.ip ?? null,
      user_agent: meta.userAgent?.slice(0, 300) ?? null,
    });
    return token;
  }

  /** Procesa la cola apenas se confirmó la transacción (sin demorar la respuesta). */
  function sendQueuedMails() {
    void queue.drain();
  }

  async function notify(userId: string, event: SecurityEvent) {
    await db
      .transaction()
      .execute((trx) => queue.send(trx, jobs.securityNotice, { userId, event }));
    sendQueuedMails();
    await recordPlatformEvent(db, logger, `security.${event.kind}`, { userId });
  }

  /**
   * Anota el dispositivo (cookie propia) y la red de la IP; si alguno es nuevo, y no es el primer
   * inicio de sesión de la cuenta, manda el aviso. Devuelve la cookie del dispositivo.
   */
  async function recordLogin(userId: string, meta: RequestMeta) {
    const deviceToken =
      meta.deviceToken && /^[\w-]{20,100}$/.test(meta.deviceToken) ? meta.deviceToken : newToken();
    const entries: { kind: 'device' | 'network'; value_hash: string }[] = [
      { kind: 'device', value_hash: hash(`device|${deviceToken}`) },
    ];
    const network = networkOf(meta.ip);
    if (network) entries.push({ kind: 'network', value_hash: hash(`network|${network}`) });
    const { firstLogin, unknown } = await repo.touchKnownLogins(db, userId, entries, now());
    if (!firstLogin && unknown.length > 0) {
      await notify(userId, {
        kind: 'new_login',
        at: now(),
        device: describeDevice(meta.userAgent),
        ip: meta.ip ?? 'desconocida',
      });
    }
    return deviceToken;
  }

  async function openSession(row: UserRow, meta: RequestMeta): Promise<OpenedSession> {
    const token = await startSession(db, row.id, meta);
    return { user: toUser(row), token, deviceToken: await recordLogin(row.id, meta) };
  }

  /**
   * Anota el envío de un código por mail (uno por minuto y 5 por hora) y lo encola: el código se
   * crea al mandar el mail, así nunca queda en claro en la cola.
   */
  async function sendEmailCode(userId: string, purpose: MfaEmailPurpose) {
    await db.transaction().execute(async (trx) => {
      const previous = await repo.findEmailCodeSends(trx, userId, purpose);
      const next = nextSend(previous, now());
      if (!next.ok) {
        const seconds = Math.ceil(next.retryInMs / 1000);
        const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} minutos` : `${seconds} segundos`;
        throw new AppError(
          429,
          'RATE_LIMITED',
          `Ya te mandamos un código hace poco. Podés pedir otro en ${wait}.`,
        );
      }
      await repo.recordEmailCodeSend(trx, {
        user_id: userId,
        purpose,
        sent_at: now(),
        window_started_at: next.windowStartedAt,
        sends_in_window: next.sendsInWindow,
      });
      await queue.send(trx, jobs.mfaEmailCode, { userId, purpose });
    });
    sendQueuedMails();
  }

  /** Código del mail: 5 intentos, vence a los 10 minutos y sirve una sola vez. */
  async function checkEmailCode(userId: string, purpose: MfaEmailPurpose, code: string) {
    const stored = await repo.useEmailCodeAttempt(
      db,
      userId,
      purpose,
      EMAIL_CODE_MAX_ATTEMPTS,
      now(),
    );
    if (!stored || !sameHash(stored, hashEmailCode(code, userId, purpose, deps.mfaKey))) {
      return false;
    }
    return repo.consumeEmailCode(db, userId, purpose, stored);
  }

  /**
   * Código del método activo (6 dígitos de la app o del mail) o de recuperación; `null` si no vale.
   * Los códigos por mail de entrar y de Mi cuenta son distintos (`emailPurpose`).
   */
  async function checkSecondFactor(
    userId: string,
    code: string,
    allowRecovery: boolean,
    emailPurpose: MfaEmailPurpose,
  ) {
    const totp = await repo.findTotp(db, userId);
    if (!totp || !mfaMethodOf(totp)) return null;
    const trimmed = code.trim();
    if (/^\d{6}$/.test(trimmed) && totp.email_mfa_enabled_at) {
      return (await checkEmailCode(userId, emailPurpose, trimmed)) ? ('email' as const) : null;
    }
    if (/^\d{6}$/.test(trimmed) && totp.totp_secret) {
      const lastStep = totp.totp_last_step === null ? null : Number(totp.totp_last_step);
      const step = matchTotp(box.open(totp.totp_secret), trimmed, now(), lastStep);
      if (step === null) return null;
      return (await repo.claimTotpStep(db, userId, step)) ? ('totp' as const) : null;
    }
    if (!allowRecovery) return null;
    const used = await repo.consumeRecoveryCode(db, userId, hashRecovery(trimmed), now());
    return used ? ('recovery' as const) : null;
  }

  async function assertPassword(userId: string, password: string) {
    const totp = await repo.findTotp(db, userId);
    if (!totp || !(await verifyPassword(totp.password_hash, password))) {
      const message = 'La contraseña no es correcta';
      throw new AppError(422, 'VALIDATION_ERROR', message, [{ path: ['password'], message }]);
    }
    return totp;
  }

  async function issueRecoveryCodes(trx: Kysely<Database>, userId: string) {
    const codes = newRecoveryCodes();
    await repo.replaceRecoveryCodes(trx, userId, codes.map(hashRecovery));
    return codes;
  }

  async function issueLink(userId: string, purpose: 'verify_email' | 'reset_password') {
    const token = newToken();
    const ttl = purpose === 'verify_email' ? VERIFY_EMAIL_TTL_MS : RESET_PASSWORD_TTL_MS;
    await db.transaction().execute(async (trx) => {
      await repo.expireEmailTokens(trx, userId, purpose, now());
      await repo.insertEmailToken(trx, {
        user_id: userId,
        purpose,
        token_hash: hash(token),
        expires_at: new Date(now().getTime() + ttl),
      });
    });
    return token;
  }

  return {
    /**
     * Misma respuesta exista o no la cuenta (no revela qué mails están registrados): la cuenta
     * nueva recibe el enlace para confirmar el mail y la que ya existe, un aviso. La sesión
     * empieza al confirmar el mail, así «registrarse y entrar» tampoco lo revela.
     *
     * Devuelve la espera de esta ventana (`resumeSignup`): con la cuenta nueva se guarda; con
     * una que ya existía es un token cualquiera que nunca sirve, porque quien se registró no es
     * necesariamente el dueño.
     */
    /**
     * `afterCreate` corre en la misma transacción solo si la cuenta se creó (no si el mail ya
     * tenía una): lo usa el código de crear cuenta por rol para darle su negocio de ejemplo.
     */
    async register(
      input: z.output<typeof registerInputSchema>,
      { afterCreate }: { afterCreate?: SignupHook | undefined } = {},
    ) {
      await assertNotPwned(input.password);
      const passwordHash = await hashPassword(input.password);
      const wait = newToken();
      await db
        .transaction()
        .execute(async (trx) => {
          const user = await repo.insertUser(trx, {
            email: input.email,
            name: input.name,
            password_hash: passwordHash,
          });
          await repo.insertEmailToken(trx, {
            user_id: user.id,
            purpose: 'signup_wait',
            token_hash: hash(wait),
            expires_at: new Date(now().getTime() + VERIFY_EMAIL_TTL_MS),
          });
          await afterCreate?.(trx, user.id);
          await queue.send(trx, jobs.verificationRequested, { userId: user.id });
        })
        .catch(async (err: unknown) => {
          if (!isUniqueViolation(err)) throw err;
          await db
            .transaction()
            .execute((trx) => queue.send(trx, jobs.registeredAgain, { email: input.email }));
        });
      sendQueuedMails();
      return { wait };
    },

    /**
     * La ventana que creó la cuenta abre la sesión cuando el mail ya se confirmó (también desde
     * otro dispositivo): tiene la contraseña recién elegida y el mail probó ser del dueño.
     */
    async resumeSignup(wait: string, meta: RequestMeta): Promise<OpenedSession | null> {
      const opened = await db.transaction().execute(async (trx) => {
        const userId = await repo.consumeSignupWait(trx, hash(wait), now());
        const row = userId ? await repo.findUserById(trx, userId) : undefined;
        return row ? { row, token: await startSession(trx, row.id, meta) } : null;
      });
      if (!opened) return null;
      const { row, token } = opened;
      return { user: toUser(row), token, deviceToken: await recordLogin(row.id, meta) };
    },

    /** Confirma el mail y abre la sesión: abrir el enlace prueba que el mail es suyo. */
    async verifyEmail(token: string, meta: RequestMeta): Promise<OpenedSession> {
      const { row, token: session } = await db.transaction().execute(async (trx) => {
        const userId = await repo.consumeEmailToken(trx, 'verify_email', hash(token), now());
        if (!userId) throw invalidLink();
        await repo.markEmailVerified(trx, userId, now());
        const row = await repo.findUserById(trx, userId);
        if (!row) throw invalidLink();
        return { row, token: await startSession(trx, userId, meta) };
      });
      return { user: toUser(row), token: session, deviceToken: await recordLogin(row.id, meta) };
    },

    async resendVerification(user: User) {
      if (user.emailVerified) return;
      await db
        .transaction()
        .execute((trx) => queue.send(trx, jobs.verificationRequested, { userId: user.id }));
      sendQueuedMails();
    },

    /** Reenvío sin sesión: mismo trabajo y misma respuesta exista o no la cuenta (D49). */
    async resendVerificationByEmail(email: string) {
      await db
        .transaction()
        .execute((trx) => queue.send(trx, jobs.verificationResendRequested, { email }));
      sendQueuedMails();
    },

    async login(input: z.output<typeof loginInputSchema>, meta: RequestMeta) {
      const row = await repo.findUserByEmail(db, input.email);
      dummyHash ??= hashPassword('contraseña-de-relleno-para-igualar-tiempos');
      const ok = await verifyPassword(row?.password_hash ?? (await dummyHash), input.password);
      // Sin el mail confirmado no se entra (con la misma respuesta): si no, registrarse con
      // una contraseña propia y probar entrar revelaría si el mail ya tenía cuenta.
      if (!row || !ok || !row.email_verified_at) {
        // Sin el mail (dato personal): la IP alcanza para ver intentos repetidos en los logs.
        logger.warn({ event: 'login_failed', ip: meta.ip }, 'inicio de sesión fallido');
        await recordPlatformEvent(db, logger, 'login.failed', { userId: row?.id });
        throw new AppError(401, 'UNAUTHENTICATED', 'Mail o contraseña incorrectos');
      }
      // Con segundo factor, la contraseña solo abre un desafío: la sesión llega con el código.
      const method = mfaMethodOf(row);
      if (method) {
        const challenge = newToken();
        await repo.insertLoginChallenge(db, {
          token_hash: hash(challenge),
          user_id: row.id,
          expires_at: new Date(now().getTime() + CHALLENGE_TTL_MS),
        });
        if (method === 'email') {
          // Si se mandó uno hace menos de un minuto, sigue sirviendo ese.
          await sendEmailCode(row.id, 'login').catch((err: unknown) => {
            if (!(err instanceof AppError && err.code === 'RATE_LIMITED')) throw err;
          });
        }
        return { kind: 'mfa' as const, challenge, method };
      }
      // Siempre un token nuevo al entrar (contra fijación de sesión).
      return { kind: 'session' as const, ...(await openSession(row, meta)) };
    },

    /** Dueño de un desafío vigente (para la demora progresiva por cuenta). */
    async challengeUser(challenge: string) {
      const row = await db
        .selectFrom('login_challenges')
        .select('user_id')
        .where('token_hash', '=', hash(challenge))
        .where('expires_at', '>', now())
        .executeTakeFirst();
      return row?.user_id;
    },

    /** Segundo paso del login: código de la app o de recuperación. */
    async loginMfa(challenge: string, code: string, meta: RequestMeta): Promise<OpenedSession> {
      const userId = await repo.useChallengeAttempt(
        db,
        hash(challenge),
        CHALLENGE_MAX_ATTEMPTS,
        now(),
      );
      if (!userId) throw expiredChallenge();
      const used = await checkSecondFactor(userId, code, true, 'login');
      if (!used) {
        logger.warn({ event: 'mfa_failed', ip: meta.ip }, 'código de segundo factor incorrecto');
        await recordPlatformEvent(db, logger, 'mfa.failed', { userId });
        throw new AppError(401, 'UNAUTHENTICATED', 'El código no es correcto');
      }
      await repo.deleteChallenge(db, hash(challenge));
      const row = await repo.findUserById(db, userId);
      if (!row) throw new AppError(401, 'UNAUTHENTICATED', 'El código no es correcto');
      if (used === 'recovery') {
        const left = await repo.countRecoveryCodesLeft(db, userId);
        await notify(userId, { kind: 'recovery_code_used', left });
      }
      return openSession(row, meta);
    },

    /** «Reenviar» en la pantalla del código: otro código al mail, con el mismo desafío. */
    async resendLoginCode(challenge: string) {
      const found = await db
        .selectFrom('login_challenges')
        .select('user_id')
        .where('token_hash', '=', hash(challenge))
        .where('expires_at', '>', now())
        .executeTakeFirst();
      const userId = found?.user_id;
      const row = userId ? await repo.findTotp(db, userId) : undefined;
      if (!userId || !row || mfaMethodOf(row) !== 'email') throw expiredChallenge();
      await sendEmailCode(userId, 'login');
    },

    async mfaStatus(userId: string) {
      const totp = await repo.findTotp(db, userId);
      const method = totp ? mfaMethodOf(totp) : null;
      return {
        enabled: method !== null,
        method,
        recoveryCodesLeft: await repo.countRecoveryCodesLeft(db, userId),
      };
    },

    /** Paso 1: pide la contraseña y deja un secreto pendiente por 10 minutos. */
    async setupMfa(user: User, password: string) {
      const totp = await assertPassword(user.id, password);
      if (totp.totp_enabled_at) {
        throw new AppError(409, 'CONFLICT', 'El segundo factor ya está activado');
      }
      const secret = newTotpSecret();
      await repo.setPendingTotp(
        db,
        user.id,
        box.seal(secret),
        new Date(now().getTime() + MFA_SETUP_TTL_MS),
      );
      return { secret, uri: otpauthUri(secret, user.email) };
    },

    /** Paso 2: el primer código confirma que la app quedó bien; cierra las demás sesiones. */
    async enableMfa(user: User, code: string, sessionToken: string) {
      const totp = await repo.findTotp(db, user.id);
      const pending =
        totp?.totp_pending_secret &&
        totp.totp_pending_expires_at &&
        totp.totp_pending_expires_at > now()
          ? box.open(totp.totp_pending_secret)
          : null;
      if (!pending || totp?.totp_enabled_at) {
        throw new AppError(400, 'BAD_REQUEST', 'Empezá de nuevo: el código QR venció.');
      }
      const step = matchTotp(pending, code, now(), null);
      if (step === null) throw wrongCode();
      const switching = totp?.email_mfa_enabled_at != null;
      const codes = await db.transaction().execute(async (trx) => {
        await repo.enableTotp(trx, user.id, box.seal(pending), step, now());
        await repo.deleteOtherSessions(trx, user.id, hash(sessionToken));
        await repo.deleteUserChallenges(trx, user.id);
        return issueRecoveryCodes(trx, user.id);
      });
      await notify(
        user.id,
        switching
          ? { kind: 'mfa_method_changed', method: 'totp' }
          : { kind: 'mfa_enabled', method: 'totp' },
      );
      return codes;
    },

    /**
     * Código por mail, paso 1: pide la contraseña y manda un código de configuración. Con la app
     * activa, es el pedido para pasarse al mail (la app sigue hasta confirmar el código).
     */
    async startEmailMfa(user: User, password: string) {
      const row = await assertPassword(user.id, password);
      if (row.email_mfa_enabled_at) {
        throw new AppError(409, 'CONFLICT', 'El código por mail ya está activado');
      }
      await sendEmailCode(user.id, 'setup');
    },

    /** Paso 2: el código del mail lo confirma; cierra las demás sesiones y da códigos nuevos. */
    async enableEmailMfa(user: User, code: string, sessionToken: string) {
      const row = await repo.findTotp(db, user.id);
      if (!row || row.email_mfa_enabled_at) {
        throw new AppError(409, 'CONFLICT', 'El código por mail ya está activado');
      }
      if (!(await checkEmailCode(user.id, 'setup', code))) throw wrongCode();
      const switching = row.totp_enabled_at !== null;
      const codes = await db.transaction().execute(async (trx) => {
        await repo.enableEmailMfa(trx, user.id, now());
        await repo.deleteOtherSessions(trx, user.id, hash(sessionToken));
        await repo.deleteUserChallenges(trx, user.id);
        return issueRecoveryCodes(trx, user.id);
      });
      await notify(
        user.id,
        switching
          ? { kind: 'mfa_method_changed', method: 'email' }
          : { kind: 'mfa_enabled', method: 'email' },
      );
      return codes;
    },

    /** Con el código por mail activo: manda uno para desactivarlo o regenerar los de recuperación. */
    async sendAccountCode(user: User) {
      const row = await repo.findTotp(db, user.id);
      if (!row?.email_mfa_enabled_at) {
        throw new AppError(409, 'CONFLICT', 'Tu segundo factor no es por mail');
      }
      await sendEmailCode(user.id, 'setup');
    },

    /** Pide la contraseña y un código del método activo. */
    async disableMfa(user: User, input: { password: string; code: string }) {
      await assertPassword(user.id, input.password);
      if (!(await checkSecondFactor(user.id, input.code, false, 'setup'))) throw wrongCode();
      await db.transaction().execute((trx) => repo.disableTotp(trx, user.id, now()));
      await notify(user.id, { kind: 'mfa_disabled' });
    },

    /** Códigos nuevos (los anteriores dejan de servir); pide un código del método activo. */
    async regenerateRecoveryCodes(user: User, code: string) {
      if (!(await checkSecondFactor(user.id, code, false, 'setup'))) throw wrongCode();
      const codes = await db.transaction().execute((trx) => issueRecoveryCodes(trx, user.id));
      await notify(user.id, { kind: 'recovery_codes_regenerated' });
      return codes;
    },

    async logout(token: string) {
      await repo.deleteSession(db, hash(token));
    },

    /** Misma respuesta y mismo trabajo exista o no la cuenta: el mail lo decide la cola. */
    async forgotPassword(input: z.output<typeof forgotPasswordInputSchema>) {
      await db
        .transaction()
        .execute((trx) => queue.send(trx, jobs.passwordResetRequested, { email: input.email }));
      sendQueuedMails();
    },

    async resetPassword(input: z.output<typeof resetPasswordInputSchema>) {
      await assertNotPwned(input.password);
      const passwordHash = await hashPassword(input.password);
      await db.transaction().execute(async (trx) => {
        const userId = await repo.consumeEmailToken(
          trx,
          'reset_password',
          hash(input.token),
          now(),
        );
        if (!userId) throw invalidLink();
        await repo.updateUser(trx, userId, { password_hash: passwordHash });
        // Abrir el enlace prueba que el mail es suyo.
        await repo.markEmailVerified(trx, userId, now());
        await repo.expireEmailTokens(trx, userId, 'reset_password', now());
        // La ventana que registró la cuenta tampoco puede entrar: pudo no ser el dueño del mail.
        await repo.expireEmailTokens(trx, userId, 'signup_wait', now());
        await repo.deleteUserSessions(trx, userId);
        // El segundo factor sigue: el mail solo no alcanza para entrar (ver 🔐 Seguridad).
        await repo.deleteUserChallenges(trx, userId);
      });
    },

    async authenticate(token: string): Promise<Authenticated | null> {
      const tokenHash = hash(token);
      const current = now();
      const row = await repo.findSession(db, tokenHash, current);
      if (!row) return null;
      const renewed = current.getTime() - row.last_seen_at.getTime() > SESSION_RENEW_AFTER_MS;
      if (renewed) {
        await repo.renewSession(
          db,
          row.session_id,
          current,
          new Date(current.getTime() + SESSION_TTL_MS),
        );
      }
      return { user: toUser(row), renewed, mfaExempt: row.mfa_exempt };
    },

    async updateMe(
      userId: string,
      changes: { name?: string | undefined; phone?: string | null | undefined },
    ) {
      const set: { name?: string; phone?: string | null } = {};
      if (changes.name !== undefined) set.name = changes.name;
      if (changes.phone !== undefined) set.phone = changes.phone;
      return toUser(await repo.updateUser(db, userId, set));
    },

    /** Tarea programada: borra las sesiones y los enlaces de mail vencidos. */
    async purgeExpired(): Promise<number> {
      const sessions = await db
        .deleteFrom('sessions')
        .where('expires_at', '<', now())
        .executeTakeFirst();
      const tokens = await db
        .deleteFrom('email_tokens')
        .where('expires_at', '<', now())
        .executeTakeFirst();
      const challenges = await db
        .deleteFrom('login_challenges')
        .where('expires_at', '<', now())
        .executeTakeFirst();
      // Se quedan mientras cuenten para el límite de envíos de la última hora.
      const codes = await db
        .deleteFrom('mfa_email_codes')
        .where('window_started_at', '<', new Date(now().getTime() - 60 * MINUTE))
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '<', now())]))
        .executeTakeFirst();
      const known = await db
        .deleteFrom('known_logins')
        .where('last_seen_at', '<', new Date(now().getTime() - KNOWN_LOGIN_TTL_MS))
        .executeTakeFirst();
      return [sessions, tokens, challenges, codes, known].reduce(
        (total, result) => total + Number(result.numDeletedRows),
        0,
      );
    },

    /** Trabajos de la cola: crean el enlace al momento de mandar el mail (el token nunca se guarda en claro). */
    jobHandlers: {
      async [jobs.verificationRequested](data: unknown) {
        const { userId } = verificationJobSchema.parse(data);
        const user = await repo.findUserById(db, userId);
        if (!user || user.email_verified_at) return;
        const token = await issueLink(user.id, 'verify_email');
        await mailSender.send(
          verifyEmailMail(user.email, user.name, `${appUrl}/verificar-mail?token=${token}`),
        );
      },
      /** Reenvío pedido sin sesión: solo si la cuenta existe y no confirmó el mail. */
      async [jobs.verificationResendRequested](data: unknown) {
        const { email } = passwordResetJobSchema.parse(data);
        const user = await repo.findUserByEmail(db, email);
        if (!user || user.email_verified_at) return;
        const token = await issueLink(user.id, 'verify_email');
        await mailSender.send(
          verifyEmailMail(user.email, user.name, `${appUrl}/verificar-mail?token=${token}`),
        );
      },
      /** Alguien se registró con un mail que ya tiene cuenta. */
      async [jobs.registeredAgain](data: unknown) {
        const { email } = passwordResetJobSchema.parse(data);
        const user = await repo.findUserByEmail(db, email);
        if (!user) return;
        if (!user.email_verified_at) {
          const token = await issueLink(user.id, 'verify_email');
          await mailSender.send(
            verifyEmailMail(user.email, user.name, `${appUrl}/verificar-mail?token=${token}`),
          );
          return;
        }
        await mailSender.send(
          alreadyRegisteredMail(user.email, user.name, {
            login: `${appUrl}/entrar`,
            reset: `${appUrl}/recuperar-clave`,
          }),
        );
      },
      async [jobs.securityNotice](data: unknown) {
        const { userId, event } = securityJobSchema.parse(data);
        const user = await repo.findUserById(db, userId);
        if (!user) return;
        await mailSender.send(
          securityMail(user.email, user.name, event, { account: `${appUrl}/cuenta` }),
        );
      },
      /** Crea el código al mandarlo: el anterior deja de servir. */
      async [jobs.mfaEmailCode](data: unknown) {
        const { userId, purpose } = mfaEmailCodeJobSchema.parse(data);
        const user = await repo.findUserById(db, userId);
        if (!user) return;
        const code = newEmailCode();
        await repo.storeEmailCode(
          db,
          userId,
          purpose,
          hashEmailCode(code, userId, purpose, deps.mfaKey),
          new Date(now().getTime() + EMAIL_CODE_TTL_MS),
        );
        await mailSender.send(mfaEmailCodeMail(user.email, user.name, code, purpose));
      },
      async [jobs.passwordResetRequested](data: unknown) {
        const { email } = passwordResetJobSchema.parse(data);
        const user = await repo.findUserByEmail(db, email);
        if (!user) {
          logger.info('recuperación pedida para un mail sin cuenta');
          return;
        }
        const token = await issueLink(user.id, 'reset_password');
        await mailSender.send(
          resetPasswordMail(user.email, user.name, `${appUrl}/restablecer-clave?token=${token}`),
        );
      },
    },
  };
}
