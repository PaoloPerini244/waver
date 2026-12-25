import { sql, type Kysely } from 'kysely';

/**
 * Permisos de `turnok_api`, el usuario de la API (ver 🔐 Seguridad › Roles de la base): leer y
 * escribir filas, nunca cambiar el esquema ni ser dueño de nada. Se reaplican en cada `db:migrate`
 * (son idempotentes): cubren las tablas nuevas, las que agrega una versión nueva de pg-boss y una
 * base restaurada con `pg_restore --no-privileges`.
 */
export async function grantApiRole<DB>(db: Kysely<DB>): Promise<void> {
  await sql
    .raw(
      `
revoke create on schema public from public;
grant usage on schema public to turnok_api;
grant select, insert, update, delete on all tables in schema public to turnok_api;
revoke all on kysely_migration, kysely_migration_lock from turnok_api;
-- Lo que solo se agrega: la API no lo edita ni lo borra.
revoke update, delete on audit_log, platform_audit_log, platform_events, product_events, notifications_sent from turnok_api;
grant usage on all sequences in schema public to turnok_api;

-- Cola de pg-boss: la instala y la actualiza el dueño; la API solo la usa.
grant usage on schema pgboss to turnok_api;
grant select, insert, update, delete on all tables in schema pgboss to turnok_api;
grant usage on all sequences in schema pgboss to turnok_api;
grant execute on all functions in schema pgboss to turnok_api;

-- Panel de la plataforma: solo ejecutar sus funciones de lectura (security definer).
grant usage on schema platform to turnok_api;
grant execute on all functions in schema platform to turnok_api;
`,
    )
    .execute(db);
}
