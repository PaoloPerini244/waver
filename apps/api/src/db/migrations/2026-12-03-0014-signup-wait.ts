import { sql, type Kysely } from 'kysely';

// La ventana que creó la cuenta sigue sola cuando el mail se confirma en otro dispositivo (ver
// 🔐 Seguridad › Registro). Aditiva: suma el propósito `signup_wait` a `email_tokens`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table email_tokens drop constraint email_tokens_purpose_check`.execute(db);
  await sql`
    alter table email_tokens add constraint email_tokens_purpose_check
      check (purpose in ('verify_email', 'reset_password', 'signup_wait'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from email_tokens where purpose = 'signup_wait'`.execute(db);
  await sql`alter table email_tokens drop constraint email_tokens_purpose_check`.execute(db);
  await sql`
    alter table email_tokens add constraint email_tokens_purpose_check
      check (purpose in ('verify_email', 'reset_password'))`.execute(db);
}
