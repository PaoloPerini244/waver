import { sql, type Kysely } from 'kysely';

/**
 * Panel de la plataforma, Hito 19: seguridad, auditoría, operación y privacidad.
 *
 * `platform_events` guarda lo que antes solo quedaba en los logs: logins y códigos fallidos,
 * bloqueos por intentos, cambios de seguridad, exportaciones y borrados de cuenta, errores de la
 * API y el pulso del Worker de cron. Solo se agrega (la API no edita ni borra; la purga a los 90
 * días la hace `platform.purge_events()`). Sin IP, mail ni contenido de los pedidos: el id de la
 * cuenta (si hay) y datos técnicos mínimos.
 *
 * Las lecturas siguen el patrón de 0010 y 0011: funciones `security definer` de solo lectura.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create table platform_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  user_id uuid,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index platform_events_kind_created_idx on platform_events (kind, created_at desc);
create index platform_events_created_idx on platform_events (created_at);
create index audit_log_created_id_idx on audit_log (created_at desc, id desc);
create index platform_audit_log_created_id_idx on platform_audit_log (created_at desc, id desc);

create function platform.iso(at timestamptz) returns text
language sql immutable
set search_path = pg_catalog, pg_temp
as $fn$
  select to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$fn$;

-- Seguridad: intentos fallidos, bloqueos, cambios de seguridad y administradores sin segundo factor.
create function platform.security() returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select jsonb_build_object(
    'counts', (
      select jsonb_build_object(
        'loginFailed24h', count(*) filter (
          where kind = 'login.failed' and created_at >= now() - interval '24 hours'),
        'loginFailed7d', count(*) filter (where kind = 'login.failed'),
        'mfaFailed7d', count(*) filter (where kind = 'mfa.failed'),
        'rateLimited7d', count(*) filter (where kind = 'rate.limited'),
        'securityChanges7d', count(*) filter (where kind like 'security.%')
      )
      from public.platform_events
      where created_at >= now() - interval '7 days'
    ),
    'adminsWithoutMfa', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'email', a.email, 'businesses', a.businesses
      ) order by a.email), '[]')
      from (
        select u.email, count(*) as businesses
        from public.users u
        join public.business_members m on m.user_id = u.id
        where m.role = 'admin' and m.archived_at is null
          and u.totp_enabled_at is null and not u.mfa_exempt
        group by u.email
        limit 100
      ) as a
    ),
    'recent', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'at', platform.iso(e.created_at),
        'email', (select u.email from public.users u where u.id = e.user_id),
        'path', e.data->>'path'
      ) order by e.created_at desc, e.id desc), '[]')
      from (
        select * from public.platform_events
        where kind in ('login.failed', 'mfa.failed', 'rate.limited') or kind like 'security.%'
        order by created_at desc, id desc
        limit 50
      ) as e
    )
  )
$fn$;

-- Auditoría: la de los negocios y la de la plataforma juntas, de lo más nuevo a lo más viejo.
-- De la de los negocios sale la acción y sobre qué, no los datos (pueden ser de clientes).
create function platform.audit(
  p_scope text, p_action text, p_business uuid, p_actor text,
  p_from timestamptz, p_to timestamptz,
  p_before_at timestamptz, p_before_id uuid, p_limit int
) returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'scope', e.scope,
    'at', platform.iso(e.created_at),
    'actorEmail', (select u.email from public.users u where u.id = e.actor_user_id),
    'action', e.action,
    'businessId', e.business_id,
    'businessName', (select b.name from public.businesses b where b.id = e.business_id),
    'entityType', e.entity_type,
    'data', e.data,
    'cursor', platform.cursor_of(e.created_at, e.id)
  ) order by e.created_at desc, e.id desc), '[]')
  from (
    select * from (
      select a.id, 'business' as scope, a.created_at, a.actor_user_id, a.action, a.business_id,
        a.entity_type, null::jsonb as data
      from public.audit_log a
      where p_scope is null or p_scope = 'business'
      union all
      select p.id, 'platform', p.created_at, p.actor_user_id, p.action, null, null, p.data
      from public.platform_audit_log p
      where (p_scope is null or p_scope = 'platform') and p_business is null
    ) as all_entries
    where (p_before_at is null or (created_at, id) < (p_before_at, p_before_id))
      and (p_action is null or strpos(lower(action), lower(p_action)) > 0)
      and (p_business is null or business_id = p_business)
      and (p_from is null or created_at >= p_from)
      and (p_to is null or created_at < p_to)
      and (
        p_actor is null
        or exists (
          select 1 from public.users u
          where u.id = actor_user_id and strpos(lower(u.email), lower(p_actor)) > 0
        )
      )
    order by created_at desc, id desc
    limit least(greatest(p_limit, 1), 51)
  ) as e
$fn$;

-- Operación: cola, pulso del cron, errores de la API y tamaño de la base.
create function platform.operation() returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select jsonb_build_object(
    'database', jsonb_build_object(
      'sizeBytes', pg_database_size(current_database()),
      'filesBytes', (select coalesce(sum(size_bytes), 0) from public.files)
    ),
    'queue', (
      select jsonb_build_object(
        'failed7d', count(*) filter (
          where state = 'failed' and created_on >= now() - interval '7 days'),
        'late', count(*) filter (
          where state in ('created', 'retry') and start_after < now() - interval '15 minutes'),
        'active', count(*) filter (where state = 'active')
      )
      from pgboss.job
    ),
    'failedJobs', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', j.name, 'at', platform.iso(j.created_on), 'retries', j.retry_count
      ) order by j.created_on desc), '[]')
      from (
        select name, created_on, retry_count from pgboss.job
        where state = 'failed'
        order by created_on desc
        limit 20
      ) as j
    ),
    'cron', (
      select jsonb_build_object(
        'lastAt', platform.iso(max(created_at)),
        -- Sin corridas, lista vacía (la subconsulta sin filas da null).
        'lastFailed', coalesce((
          select e.data->'failed' from public.platform_events e
          where e.kind = 'cron.run' order by e.created_at desc limit 1
        ), '[]'),
        'runs24h', count(*) filter (where created_at >= now() - interval '24 hours')
      )
      from public.platform_events
      where kind = 'cron.run'
    ),
    'apiErrors', (
      select jsonb_build_object(
        'errors24h', count(*) filter (where created_at >= now() - interval '24 hours'),
        'errors7d', count(*)
      )
      from public.platform_events
      where kind = 'api.error' and created_at >= now() - interval '7 days'
    ),
    'recentErrors', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id,
        'at', platform.iso(e.created_at),
        'method', e.data->>'method',
        'path', e.data->>'path'
      ) order by e.created_at desc, e.id desc), '[]')
      from (
        select * from public.platform_events where kind = 'api.error'
        order by created_at desc, id desc
        limit 20
      ) as e
    )
  )
$fn$;

-- Privacidad (Ley 25.326): exportaciones y borrados de cuenta. De un borrado no queda la cuenta.
create function platform.privacy() returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select jsonb_build_object(
    'exports30', (select count(*) from public.platform_events
      where kind = 'privacy.export' and created_at >= now() - interval '30 days'),
    'deletions30', (select count(*) from public.platform_events
      where kind = 'privacy.delete' and created_at >= now() - interval '30 days'),
    'recent', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id,
        'kind', e.kind,
        'at', platform.iso(e.created_at),
        'email', (select u.email from public.users u where u.id = e.user_id)
      ) order by e.created_at desc, e.id desc), '[]')
      from (
        select * from public.platform_events
        where kind in ('privacy.export', 'privacy.delete')
        order by created_at desc, id desc
        limit 50
      ) as e
    )
  )
$fn$;

-- Purga de eventos viejos (la API no puede borrar en platform_events).
create function platform.purge_events() returns int
language sql volatile security definer
set search_path = pg_catalog, pg_temp
as $fn$
  with gone as (
    delete from public.platform_events where created_at < now() - interval '90 days' returning 1
  )
  select count(*)::int from gone
$fn$;

revoke all on all functions in schema platform from public;
`,
    )
    .execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
drop function platform.purge_events();
drop function platform.privacy();
drop function platform.operation();
drop function platform.audit(text, text, uuid, text, timestamptz, timestamptz, timestamptz, uuid, int);
drop function platform.security();
drop function platform.iso(timestamptz);
drop index platform_audit_log_created_id_idx;
drop index audit_log_created_id_idx;
drop table platform_events;
`,
    )
    .execute(db);
}
