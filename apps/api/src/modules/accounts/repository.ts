import type { Kysely } from 'kysely';
import type { Database, EmailTokenPurpose, MfaEmailPurpose } from '../../db/schema.ts';

type Db = Kysely<Database>;

const userColumns = [
  'users.id',
  'users.email',
  'users.name',
  'users.phone',
  'users.email_verified_at',
  'users.totp_enabled_at',
  'users.email_mfa_enabled_at',
  'users.mfa_exempt',
] as const;

export function findUserById(db: Db, id: string) {
  return db.selectFrom('users').select(userColumns).where('id', '=', id).executeTakeFirst();
}

export function findUserByEmail(db: Db, email: string) {
  return db
    .selectFrom('users')
    .select([...userColumns, 'users.password_hash'])
    .where('email', '=', email)
    .executeTakeFirst();
}

export function insertUser(db: Db, user: { email: string; name: string; password_hash: string }) {
  return db.insertInto('users').values(user).returning(userColumns).executeTakeFirstOrThrow();
}

export function updateUser(
  db: Db,
  id: string,
  changes: { name?: string; phone?: string | null; password_hash?: string },
) {
  return db
    .updateTable('users')
    .set({ ...changes, updated_at: new Date() })
    .where('id', '=', id)
    .returning(userColumns)
    .executeTakeFirstOrThrow();
}

export async function markEmailVerified(db: Db, id: string, at: Date) {
  await db
    .updateTable('users')
    .set({ email_verified_at: at, updated_at: at })
    .where('id', '=', id)
    .where('email_verified_at', 'is', null)
    .execute();
}

export async function insertSession(
  db: Db,
  session: {
    token_hash: string;
    user_id: string;
    expires_at: Date;
    ip: string | null;
    user_agent: string | null;
  },
) {
  await db.insertInto('sessions').values(session).execute();
}

export function findSession(db: Db, tokenHash: string, now: Date) {
  return db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select([...userColumns, 'sessions.id as session_id', 'sessions.last_seen_at'])
    .where('sessions.token_hash', '=', tokenHash)
    .where('sessions.expires_at', '>', now)
    .executeTakeFirst();
}

export async function renewSession(db: Db, sessionId: string, now: Date, expiresAt: Date) {
  await db
    .updateTable('sessions')
    .set({ last_seen_at: now, expires_at: expiresAt })
    .where('id', '=', sessionId)
    .execute();
}

export async function deleteSession(db: Db, tokenHash: string) {
  await db.deleteFrom('sessions').where('token_hash', '=', tokenHash).execute();
}

/** Cierra las demás sesiones de la persona (al activar el segundo factor). */
export async function deleteOtherSessions(db: Db, userId: string, keepTokenHash: string) {
  await db
    .deleteFrom('sessions')
    .where('user_id', '=', userId)
    .where('token_hash', '!=', keepTokenHash)
    .execute();
}

export async function deleteUserSessions(db: Db, userId: string) {
  await db.deleteFrom('sessions').where('user_id', '=', userId).execute();
}

export async function insertEmailToken(
  db: Db,
  token: { user_id: string; purpose: EmailTokenPurpose; token_hash: string; expires_at: Date },
) {
  await db.insertInto('email_tokens').values(token).execute();
}

/** Marca el token como usado si sigue vigente; devuelve su usuario. Un solo uso, aun en carrera. */
export async function consumeEmailToken(
  db: Db,
  purpose: EmailTokenPurpose,
  tokenHash: string,
  now: Date,
) {
  const row = await db
    .updateTable('email_tokens')
    .set({ used_at: now })
    .where('token_hash', '=', tokenHash)
    .where('purpose', '=', purpose)
    .where('used_at', 'is', null)
    .where('expires_at', '>', now)
    .returning('user_id')
    .executeTakeFirst();
  return row?.user_id;
}

/**
 * Usa la espera de la ventana que creó la cuenta, solo si el mail ya está confirmado (desde
 * cualquier dispositivo). Devuelve la cuenta, o nada mientras siga sin confirmar.
 */
export async function consumeSignupWait(db: Db, tokenHash: string, now: Date) {
  const row = await db
    .updateTable('email_tokens')
    .from('users')
    .set({ used_at: now })
    .whereRef('users.id', '=', 'email_tokens.user_id')
    .where('users.email_verified_at', 'is not', null)
    .where('email_tokens.token_hash', '=', tokenHash)
    .where('email_tokens.purpose', '=', 'signup_wait')
    .where('email_tokens.used_at', 'is', null)
    .where('email_tokens.expires_at', '>', now)
    .returning('email_tokens.user_id')
    .executeTakeFirst();
  return row?.user_id;
}

/** Invalida los enlaces pendientes de ese tipo (al pedir uno nuevo o al usarlo). */
export async function expireEmailTokens(
  db: Db,
  userId: string,
  purpose: EmailTokenPurpose,
  now: Date,
) {
  await db
    .updateTable('email_tokens')
    .set({ used_at: now })
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .where('used_at', 'is', null)
    .execute();
}

// Segundo factor

export function findTotp(db: Db, userId: string) {
  return db
    .selectFrom('users')
    .select([
      'password_hash',
      'totp_secret',
      'totp_enabled_at',
      'totp_last_step',
      'totp_pending_secret',
      'totp_pending_expires_at',
      'email_mfa_enabled_at',
    ])
    .where('id', '=', userId)
    .executeTakeFirst();
}

export async function setPendingTotp(db: Db, userId: string, sealed: string, expiresAt: Date) {
  await db
    .updateTable('users')
    .set({ totp_pending_secret: sealed, totp_pending_expires_at: expiresAt })
    .where('id', '=', userId)
    .execute();
}

/** Pasa el secreto pendiente a activo, con el paso del código que lo confirmó. */
export async function enableTotp(db: Db, userId: string, sealed: string, step: number, at: Date) {
  await db
    .updateTable('users')
    .set({
      totp_secret: sealed,
      totp_enabled_at: at,
      totp_last_step: step,
      totp_pending_secret: null,
      totp_pending_expires_at: null,
      email_mfa_enabled_at: null,
      updated_at: at,
    })
    .where('id', '=', userId)
    .execute();
}

export async function disableTotp(db: Db, userId: string, at: Date) {
  await db
    .updateTable('users')
    .set({
      totp_secret: null,
      totp_enabled_at: null,
      totp_last_step: null,
      email_mfa_enabled_at: null,
      updated_at: at,
    })
    .where('id', '=', userId)
    .execute();
  await db.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
  await db.deleteFrom('mfa_email_codes').where('user_id', '=', userId).execute();
}

/** Pasa al código por mail (y deja de usar la app, si la tenía). */
export async function enableEmailMfa(db: Db, userId: string, at: Date) {
  await db
    .updateTable('users')
    .set({
      email_mfa_enabled_at: at,
      totp_secret: null,
      totp_enabled_at: null,
      totp_last_step: null,
      totp_pending_secret: null,
      totp_pending_expires_at: null,
      updated_at: at,
    })
    .where('id', '=', userId)
    .execute();
}

/** Envíos del código por mail: lo que hace falta para el límite (uno por minuto, 5 por hora). */
export function findEmailCodeSends(db: Db, userId: string, purpose: MfaEmailPurpose) {
  return db
    .selectFrom('mfa_email_codes')
    .select(['sent_at', 'window_started_at', 'sends_in_window'])
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .forUpdate()
    .executeTakeFirst();
}

/** Anota un envío; el código lo pone después el trabajo de la cola (`storeEmailCode`). */
export async function recordEmailCodeSend(
  db: Db,
  row: {
    user_id: string;
    purpose: MfaEmailPurpose;
    sent_at: Date;
    window_started_at: Date;
    sends_in_window: number;
  },
) {
  await db
    .insertInto('mfa_email_codes')
    .values(row)
    .onConflict((oc) =>
      oc.columns(['user_id', 'purpose']).doUpdateSet({
        sent_at: row.sent_at,
        window_started_at: row.window_started_at,
        sends_in_window: row.sends_in_window,
      }),
    )
    .execute();
}

/** Código nuevo (el anterior deja de servir), con los intentos en cero. */
export async function storeEmailCode(
  db: Db,
  userId: string,
  purpose: MfaEmailPurpose,
  codeHash: string,
  expiresAt: Date,
) {
  await db
    .updateTable('mfa_email_codes')
    .set({ code_hash: codeHash, expires_at: expiresAt, attempts: 0 })
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .execute();
}

/** Suma un intento y devuelve el hash vigente, o nada si venció o se gastaron los intentos. */
export async function useEmailCodeAttempt(
  db: Db,
  userId: string,
  purpose: MfaEmailPurpose,
  maxAttempts: number,
  now: Date,
) {
  const row = await db
    .updateTable('mfa_email_codes')
    .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .where('code_hash', 'is not', null)
    .where('expires_at', '>', now)
    .where('attempts', '<', maxAttempts)
    .returning('code_hash')
    .executeTakeFirst();
  return row?.code_hash ?? undefined;
}

/** Gasta el código (un solo uso): solo uno de dos pedidos a la vez con el mismo código lo logra. */
export async function consumeEmailCode(
  db: Db,
  userId: string,
  purpose: MfaEmailPurpose,
  codeHash: string,
) {
  const row = await db
    .updateTable('mfa_email_codes')
    .set({ code_hash: null, expires_at: null })
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .where('code_hash', '=', codeHash)
    .returning('user_id')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Guarda el paso solo si es posterior al último aceptado (en una sola sentencia: dos pedidos a la
 * vez con el mismo código no entran los dos).
 */
export async function claimTotpStep(db: Db, userId: string, step: number) {
  const row = await db
    .updateTable('users')
    .set({ totp_last_step: step })
    .where('id', '=', userId)
    .where('totp_enabled_at', 'is not', null)
    .where((eb) =>
      eb.or([eb('totp_last_step', 'is', null), eb('totp_last_step', '<', String(step))]),
    )
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function replaceRecoveryCodes(db: Db, userId: string, hashes: string[]) {
  await db.deleteFrom('recovery_codes').where('user_id', '=', userId).execute();
  await db
    .insertInto('recovery_codes')
    .values(hashes.map((code_hash) => ({ user_id: userId, code_hash })))
    .execute();
}

/** Usa un código de recuperación (una sola vez). */
export async function consumeRecoveryCode(db: Db, userId: string, codeHash: string, at: Date) {
  const row = await db
    .updateTable('recovery_codes')
    .set({ used_at: at })
    .where('user_id', '=', userId)
    .where('code_hash', '=', codeHash)
    .where('used_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function countRecoveryCodesLeft(db: Db, userId: string) {
  const row = await db
    .selectFrom('recovery_codes')
    .select((eb) => eb.fn.countAll<string>().as('left'))
    .where('user_id', '=', userId)
    .where('used_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.left);
}

export async function insertLoginChallenge(
  db: Db,
  challenge: { token_hash: string; user_id: string; expires_at: Date },
) {
  await db.insertInto('login_challenges').values(challenge).execute();
}

/** Suma un intento al desafío y devuelve su usuario, o nada si venció o se gastaron los intentos. */
export async function useChallengeAttempt(
  db: Db,
  tokenHash: string,
  maxAttempts: number,
  now: Date,
) {
  const row = await db
    .updateTable('login_challenges')
    .set((eb) => ({ attempts: eb('attempts', '+', 1) }))
    .where('token_hash', '=', tokenHash)
    .where('expires_at', '>', now)
    .where('attempts', '<', maxAttempts)
    .returning('user_id')
    .executeTakeFirst();
  return row?.user_id;
}

export async function deleteChallenge(db: Db, tokenHash: string) {
  await db.deleteFrom('login_challenges').where('token_hash', '=', tokenHash).execute();
}

export async function deleteUserChallenges(db: Db, userId: string) {
  await db.deleteFrom('login_challenges').where('user_id', '=', userId).execute();
}

/** Qué dispositivos y redes de la lista ya conocía; las agrega o renueva. */
export async function touchKnownLogins(
  db: Db,
  userId: string,
  entries: { kind: 'device' | 'network'; value_hash: string }[],
  at: Date,
) {
  const known = await db
    .selectFrom('known_logins')
    .select(['kind', 'value_hash'])
    .where('user_id', '=', userId)
    .execute();
  await db
    .insertInto('known_logins')
    .values(entries.map((entry) => ({ ...entry, user_id: userId, last_seen_at: at })))
    .onConflict((oc) =>
      oc.columns(['user_id', 'kind', 'value_hash']).doUpdateSet({ last_seen_at: at }),
    )
    .execute();
  return {
    firstLogin: known.length === 0,
    unknown: entries.filter(
      (entry) => !known.some((k) => k.kind === entry.kind && k.value_hash === entry.value_hash),
    ),
  };
}
