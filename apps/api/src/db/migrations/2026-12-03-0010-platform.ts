import { sql, type Kysely } from 'kysely';

/**
 * Panel de administración de la plataforma (solo lectura; ver 🔐 Seguridad › Plataforma).
 * La API sigue con `turnok_api`: lo de toda la plataforma lo leen funciones `security definer`
 * del esquema `platform`, que devuelven solo conteos; el rol no recibe `bypassrls`.
 * Los permisos de `turnok_api` los pone grantApiRole (db/roles.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
-- Quién miró qué del panel (solo se agrega, como audit_log, pero sin negocio).
create table platform_audit_log (
  id uuid primary key default uuidv7(),
  actor_user_id uuid references users (id) on delete set null,
  action text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index platform_audit_log_created_at_idx on platform_audit_log (created_at);

create schema platform;
revoke all on schema platform from public;

-- Resumen: conteos de negocios, personas, turnos, comprobantes y cola, y la tendencia de 30 días
-- por día de Argentina. Sin columnas de personas: nada que enmascarar.
create function platform.summary() returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  tz constant text := 'America/Argentina/Buenos_Aires';
  today date := (now() at time zone tz)::date;
  result jsonb;
begin
  select jsonb_build_object(
    'businesses', (
      select jsonb_build_object(
        'active', count(*) filter (where archived_at is null),
        'archived', count(*) filter (where archived_at is not null),
        'new7', count(*) filter (where created_at >= now() - interval '7 days'),
        'new30', count(*) filter (where created_at >= now() - interval '30 days'),
        'withBookings30', (
          select count(distinct business_id) from public.bookings
          where created_at >= now() - interval '30 days'
        )
      )
      from public.businesses
    ),
    'users', (
      select jsonb_build_object(
        'total', count(*),
        'new7', count(*) filter (where created_at >= now() - interval '7 days'),
        'new30', count(*) filter (where created_at >= now() - interval '30 days'),
        'verified', count(*) filter (where email_verified_at is not null),
        'mfa', count(*) filter (where totp_enabled_at is not null)
      )
      from public.users
    ),
    'bookings', (
      select jsonb_build_object(
        'created30', count(*) filter (where created_at >= now() - interval '30 days'),
        'cancelled30', count(*) filter (
          where status = 'cancelled' and updated_at >= now() - interval '30 days'
        ),
        'noShow30', count(*) filter (
          where status = 'no_show' and updated_at >= now() - interval '30 days'
        ),
        'upcoming', count(*) filter (
          where status in ('pending_payment', 'confirmed') and starts_at >= now()
        )
      )
      from public.bookings
      where created_at >= now() - interval '30 days'
         or updated_at >= now() - interval '30 days'
         or starts_at >= now()
    ),
    'receiptsPending', (
      select count(*) from public.payment_receipts where status = 'pending_review'
    ),
    'jobs7', (
      select jsonb_build_object(
        'completed', count(*) filter (where state = 'completed'),
        'failed', count(*) filter (where state = 'failed'),
        'pending', count(*) filter (where state in ('created', 'retry', 'active'))
      )
      from pgboss.job
      where created_on >= now() - interval '7 days'
    ),
    'trend', (
      select jsonb_agg(
        jsonb_build_object(
          'day', to_char(days.day, 'YYYY-MM-DD'),
          'created', coalesce(created.n, 0),
          'cancelled', coalesce(closed.cancelled, 0),
          'noShow', coalesce(closed.no_show, 0)
        )
        order by days.day
      )
      from (select today - 29 + g.n as day from generate_series(0, 29) as g (n)) as days
      left join (
        select (created_at at time zone tz)::date as day, count(*) as n
        from public.bookings
        where created_at >= now() - interval '31 days'
        group by 1
      ) as created using (day)
      left join (
        select
          (updated_at at time zone tz)::date as day,
          count(*) filter (where status = 'cancelled') as cancelled,
          count(*) filter (where status = 'no_show') as no_show
        from public.bookings
        where status in ('cancelled', 'no_show') and updated_at >= now() - interval '31 days'
        group by 1
      ) as closed using (day)
    ),
    'generatedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ) into result;
  return result;
end
$fn$;
revoke all on function platform.summary() from public;
`,
    )
    .execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
drop schema platform cascade;
drop table platform_audit_log;
`,
    )
    .execute(db);
}
