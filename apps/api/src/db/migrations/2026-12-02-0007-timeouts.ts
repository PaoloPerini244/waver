import { sql, type Kysely } from 'kysely';

// Tiempos máximos del usuario de la base (ver 🔐 Seguridad): una consulta que se cuelga o una
// transacción abierta y olvidada no retienen conexiones ni bloqueos. Van en el rol y no en el pool
// porque el pooler de Neon no pasa los parámetros de arranque; aplican desde la próxima conexión.
// `pg_dump` y `pg_restore` los apagan solos en su sesión.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter role current_user set statement_timeout = '15s'`.execute(db);
  await sql`alter role current_user set idle_in_transaction_session_timeout = '30s'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter role current_user reset statement_timeout`.execute(db);
  await sql`alter role current_user reset idle_in_transaction_session_timeout`.execute(db);
}
