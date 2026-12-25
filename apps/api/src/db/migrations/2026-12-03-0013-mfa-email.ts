import { sql, type Kysely } from 'kysely';

// Segundo factor por mail (ver 🔐 Seguridad › Segundo factor). Aditiva: la versión anterior de la
// API sigue andando con esta base. Los permisos de turnok_api los pone grantApiRole.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('users')
    // Un solo método activo: o esta columna o `totp_enabled_at`.
    .addColumn('email_mfa_enabled_at', 'timestamptz')
    .execute();

  // Un código por cuenta y propósito (entrar, o configurar y confirmar desde Mi cuenta). Solo el
  // HMAC con MFA_KEY; el código se crea al mandar el mail (`null` mientras espera en la cola).
  await db.schema
    .createTable('mfa_email_codes')
    .addColumn('user_id', 'uuid', (col) => col.notNull().references('users.id').onDelete('cascade'))
    .addColumn('purpose', 'text', (col) => col.notNull().check(sql`purpose in ('login', 'setup')`))
    .addColumn('code_hash', 'text')
    .addColumn('expires_at', 'timestamptz')
    .addColumn('attempts', 'integer', (col) => col.notNull().defaultTo(0))
    // Límite de envíos: uno por minuto y 5 por hora (ventana que arranca en el primero).
    .addColumn('sent_at', 'timestamptz', (col) => col.notNull())
    .addColumn('window_started_at', 'timestamptz', (col) => col.notNull())
    .addColumn('sends_in_window', 'integer', (col) => col.notNull().defaultTo(1))
    .addPrimaryKeyConstraint('mfa_email_codes_pkey', ['user_id', 'purpose'])
    .execute();

  // Las funciones del panel de la plataforma cuentan como «con segundo factor» también a quien lo
  // tiene por mail: se reescriben en el lugar (mismo cuerpo, solo cambia esa condición).
  await rewritePlatformFunctions(db, 'up');
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await rewritePlatformFunctions(db, 'down');
  await db.schema.dropTable('mfa_email_codes').execute();
  await db.schema.alterTable('users').dropColumn('email_mfa_enabled_at').execute();
}

async function rewritePlatformFunctions(db: Kysely<unknown>, direction: 'up' | 'down') {
  const [notNullFrom, notNullTo, nullFrom, nullTo] =
    direction === 'up'
      ? [
          String.raw`(\m\w+\.)?totp_enabled_at is not null`,
          String.raw`(\1totp_enabled_at is not null or \1email_mfa_enabled_at is not null)`,
          String.raw`(\m\w+\.)?totp_enabled_at is null`,
          String.raw`(\1totp_enabled_at is null and \1email_mfa_enabled_at is null)`,
        ]
      : [
          String.raw`\((\m\w+\.)?totp_enabled_at is not null or (\w+\.)?email_mfa_enabled_at is not null\)`,
          String.raw`\1totp_enabled_at is not null`,
          String.raw`\((\m\w+\.)?totp_enabled_at is null and (\w+\.)?email_mfa_enabled_at is null\)`,
          String.raw`\1totp_enabled_at is null`,
        ];
  await sql`
    do $$
    declare
      fn record;
      def text;
    begin
      for fn in
        select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform' and p.prokind = 'f'
      loop
        def := pg_get_functiondef(fn.oid);
        continue when def not like '%totp_enabled_at%';
        def := regexp_replace(def, ${sql.lit(notNullFrom)}, ${sql.lit(notNullTo)}, 'g');
        def := regexp_replace(def, ${sql.lit(nullFrom)}, ${sql.lit(nullTo)}, 'g');
        execute def;
      end loop;
    end
    $$`.execute(db);
}
