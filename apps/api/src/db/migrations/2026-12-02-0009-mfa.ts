import { sql, type Kysely } from 'kysely';

// Segundo factor (TOTP con códigos de recuperación) y aviso de inicio de sesión nuevo
// (ver 🔐 Seguridad › Segundo factor). Los permisos de turnok_api los pone grantApiRole.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('users')
    // Secretos cifrados con AES-256-GCM (MFA_KEY): nunca en claro.
    .addColumn('totp_secret', 'text')
    .addColumn('totp_enabled_at', 'timestamptz')
    // Último paso aceptado: el mismo código no sirve dos veces.
    .addColumn('totp_last_step', 'bigint')
    // Secreto mostrado y todavía sin confirmar con un código.
    .addColumn('totp_pending_secret', 'text')
    .addColumn('totp_pending_expires_at', 'timestamptz')
    // Solo las cuentas de la demo (contraseña pública): sin segundo factor obligatorio.
    .addColumn('mfa_exempt', 'boolean', (col) => col.notNull().defaultTo(false))
    .execute();

  await db.schema
    .createTable('recovery_codes')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('code_hash', 'text', (col) => col.notNull().unique())
    .addColumn('used_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('recovery_codes_user_id_idx')
    .on('recovery_codes')
    .column('user_id')
    .execute();

  // Contraseña bien puesta, falta el código: vive 5 minutos y admite 5 intentos.
  await db.schema
    .createTable('login_challenges')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('token_hash', 'text', (col) => col.notNull().unique())
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('attempts', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('login_challenges_user_id_idx')
    .on('login_challenges')
    .column('user_id')
    .execute();

  // Dispositivos (cookie propia) y redes (IP recortada) desde donde ya entró cada persona,
  // como HMAC: no se guardan IPs en claro.
  await db.schema
    .createTable('known_logins')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('kind', 'text', (col) => col.notNull().check(sql`kind in ('device', 'network')`))
    .addColumn('value_hash', 'text', (col) => col.notNull())
    .addColumn('last_seen_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('known_logins_pkey', ['user_id', 'kind', 'value_hash'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('known_logins').execute();
  await db.schema.dropTable('login_challenges').execute();
  await db.schema.dropTable('recovery_codes').execute();
  await db.schema
    .alterTable('users')
    .dropColumn('mfa_exempt')
    .dropColumn('totp_pending_expires_at')
    .dropColumn('totp_pending_secret')
    .dropColumn('totp_last_step')
    .dropColumn('totp_enabled_at')
    .dropColumn('totp_secret')
    .execute();
}
