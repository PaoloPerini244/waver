import { sql, type Kysely } from 'kysely';

// Tablas con RLS por negocio (migraciones 0003 a 0006).
const tenantTables = [
  'businesses',
  'files',
  'business_settings',
  'business_slug_history',
  'services',
  'resources',
  'resource_services',
  'business_members',
  'invitations',
  'availability_rules',
  'time_off',
  'custom_fields',
  'business_customers',
  'bookings',
  'payment_receipts',
  'audit_log',
  'notifications_sent',
  'product_events',
];

/**
 * Mínimo privilegio (ver 🔐 Seguridad › Roles de la base): la API se conecta con `turnok_api`,
 * que no es dueño de nada ni puede cambiar el esquema; el dueño (el usuario de Neon) solo migra.
 * Los permisos van en `db/roles.ts` (se reaplican en cada migración) y la contraseña la pone
 * `pnpm db:api-role` en cada ambiente.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
do $$
begin
  if not exists (select from pg_roles where rolname = 'turnok_api') then
    create role turnok_api login noinherit;
  end if;
end
$$;
-- Los tiempos máximos de D50 también para la API.
alter role turnok_api set statement_timeout = '15s';
alter role turnok_api set idle_in_transaction_session_timeout = '30s';
-- Para pasar a turnok_app (set local role) dentro de un negocio. Con noinherit no hereda sus
-- permisos ni sus políticas: fuera de withTenant valen solo los suyos.
grant turnok_app to turnok_api;

-- Límites de intentos compartidos entre instancias y reinicios. La clave es un hash (sin mails
-- ni IPs a la vista).
create table rate_limits (
  key text primary key,
  count integer not null,
  expires_at timestamptz not null
);
create index rate_limits_expires_at_idx on rate_limits (expires_at);

-- businesses no tenía RLS: dentro de un negocio, turnok_app (que puede editarla) solo ve la suya.
alter table businesses enable row level security;
create policy businesses_tenant on businesses to turnok_app
  using (id = (select nullif(current_setting('app.business_id', true), '')::uuid))
  with check (id = (select nullif(current_setting('app.business_id', true), '')::uuid));

-- Los permisos de la API los pone grantApiRole (db/roles.ts) en cada db:migrate.
`,
    )
    .execute(db);

  // Fuera de un negocio (rutas /me, públicas y tareas) la API ve las filas con su propia política;
  // el aislamiento entre negocios sigue en withTenant, que pasa a turnok_app.
  for (const table of tenantTables) {
    await sql
      .raw(`create policy ${table}_api on ${table} to turnok_api using (true) with check (true);`)
      .execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of tenantTables) {
    await sql.raw(`drop policy ${table}_api on ${table};`).execute(db);
  }
  await sql
    .raw(
      `
drop policy businesses_tenant on businesses;
alter table businesses disable row level security;
drop table rate_limits;
revoke all on all tables in schema public from turnok_api;
revoke all on all sequences in schema public from turnok_api;
revoke all on all tables in schema pgboss from turnok_api;
revoke all on all sequences in schema pgboss from turnok_api;
revoke all on all functions in schema pgboss from turnok_api;
revoke all on schema public, pgboss from turnok_api;
drop role turnok_api;
`,
    )
    .execute(db);
}
