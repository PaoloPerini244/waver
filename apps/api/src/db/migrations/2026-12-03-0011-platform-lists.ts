import { sql, type Kysely } from 'kysely';

/**
 * Panel de la plataforma, Hito 18: listas de negocios y de cuentas, y el detalle de un negocio.
 * Igual que `platform.summary()`: funciones `security definer` de solo lectura con columnas
 * mínimas (sin teléfonos, direcciones, notas ni datos de los clientes de cada negocio; de ellos,
 * solo conteos). Paginación por cursor `(created_at, id)` de lo más nuevo a lo más viejo: cada
 * fila trae su `cursor` con microsegundos para que no se salten ni repitan filas.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create index businesses_created_id_idx on businesses (created_at desc, id desc);
create index users_created_id_idx on users (created_at desc, id desc);

create function platform.cursor_of(at timestamptz, id uuid) returns text
language sql immutable
set search_path = pg_catalog, pg_temp
as $fn$
  select to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || id::text
$fn$;

-- Negocios: búsqueda por nombre, slug o mail de un administrador (sin distinguir mayúsculas).
create function platform.businesses(
  p_query text, p_before_at timestamptz, p_before_id uuid, p_limit int
) returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select coalesce(jsonb_agg(item order by created_at desc, id desc), '[]')
  from (
    select
      b.created_at,
      b.id,
      jsonb_build_object(
        'id', b.id,
        'slug', b.slug,
        'name', b.name,
        'createdAt', to_char(b.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'archived', b.archived_at is not null,
        'ownerEmail', (
          select u.email from public.business_members m
          join public.users u on u.id = m.user_id
          where m.business_id = b.id and m.role = 'admin' and m.archived_at is null
          order by m.created_at, m.user_id
          limit 1
        ),
        'members', (
          select count(*) from public.business_members m
          where m.business_id = b.id and m.archived_at is null
        ),
        'services', (
          select count(*) from public.services s
          where s.business_id = b.id and s.archived_at is null
        ),
        'bookings30', (
          select count(*) from public.bookings k
          where k.business_id = b.id and k.created_at >= now() - interval '30 days'
        ),
        'lastActivityAt', (
          select to_char(max(at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
          from (
            select max(a.created_at) as at from public.audit_log a where a.business_id = b.id
            union all
            select max(k.updated_at) from public.bookings k where k.business_id = b.id
          ) as last
        ),
        'cursor', platform.cursor_of(b.created_at, b.id)
      ) as item
    from public.businesses b
    where (p_before_at is null or (b.created_at, b.id) < (p_before_at, p_before_id))
      and (
        p_query is null
        or strpos(lower(b.name), lower(p_query)) > 0
        or strpos(lower(b.slug), lower(p_query)) > 0
        or exists (
          select 1 from public.business_members m
          join public.users u on u.id = m.user_id
          where m.business_id = b.id and m.role = 'admin'
            and strpos(lower(u.email), lower(p_query)) > 0
        )
      )
    order by b.created_at desc, b.id desc
    limit least(greatest(p_limit, 1), 51)
  ) as page
$fn$;

-- Detalle de un negocio: datos de la ficha pública, su equipo (cuentas de la plataforma) y
-- conteos. Nada de los clientes salvo cuántos son. Null si no existe.
create function platform.business(p_id uuid) returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select jsonb_build_object(
    'id', b.id,
    'slug', b.slug,
    'name', b.name,
    'timezone', b.timezone,
    'currency', b.currency,
    'createdAt', to_char(b.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'archived', b.archived_at is not null,
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'email', u.email,
        'role', m.role,
        'mfa', u.totp_enabled_at is not null,
        'archived', m.archived_at is not null
      ) order by m.created_at, m.user_id), '[]')
      from public.business_members m
      join public.users u on u.id = m.user_id
      where m.business_id = b.id
    ),
    'counts', jsonb_build_object(
      'services', (select count(*) from public.services s
        where s.business_id = b.id and s.archived_at is null),
      'resources', (select count(*) from public.resources r
        where r.business_id = b.id and r.archived_at is null),
      'customers', (select count(*) from public.business_customers c where c.business_id = b.id),
      'bookingsTotal', (select count(*) from public.bookings k where k.business_id = b.id),
      'bookings30', (select count(*) from public.bookings k
        where k.business_id = b.id and k.created_at >= now() - interval '30 days'),
      'upcoming', (select count(*) from public.bookings k
        where k.business_id = b.id and k.status in ('pending_payment', 'confirmed')
          and k.starts_at >= now()),
      'receiptsPending', (select count(*) from public.payment_receipts p
        where p.business_id = b.id and p.status = 'pending_review'),
      'files', (select count(*) from public.files f where f.business_id = b.id),
      'filesBytes', (select coalesce(sum(f.size_bytes), 0) from public.files f
        where f.business_id = b.id)
    ),
    'lastActivityAt', (
      select to_char(max(at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      from (
        select max(a.created_at) as at from public.audit_log a where a.business_id = b.id
        union all
        select max(k.updated_at) from public.bookings k where k.business_id = b.id
      ) as last
    )
  )
  from public.businesses b
  where b.id = p_id
$fn$;

-- Cuentas: búsqueda por mail o nombre. Sin teléfono ni nada del segundo factor salvo si está.
create function platform.users(
  p_query text, p_before_at timestamptz, p_before_id uuid, p_limit int
) returns jsonb
language sql stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
  select coalesce(jsonb_agg(item order by created_at desc, id desc), '[]')
  from (
    select
      u.created_at,
      u.id,
      jsonb_build_object(
        'id', u.id,
        'email', u.email,
        'name', u.name,
        'createdAt', to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'verified', u.email_verified_at is not null,
        'mfa', u.totp_enabled_at is not null,
        'mfaExempt', u.mfa_exempt,
        'lastSeenAt', (
          select to_char(max(s.last_seen_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
          from public.sessions s where s.user_id = u.id
        ),
        'businesses', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'id', b.id, 'name', b.name, 'role', m.role
          ) order by m.created_at, b.id), '[]')
          from public.business_members m
          join public.businesses b on b.id = m.business_id
          where m.user_id = u.id and m.archived_at is null
        ),
        'cursor', platform.cursor_of(u.created_at, u.id)
      ) as item
    from public.users u
    where (p_before_at is null or (u.created_at, u.id) < (p_before_at, p_before_id))
      and (
        p_query is null
        or strpos(lower(u.email), lower(p_query)) > 0
        or strpos(lower(u.name), lower(p_query)) > 0
      )
    order by u.created_at desc, u.id desc
    limit least(greatest(p_limit, 1), 51)
  ) as page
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
drop function platform.users(text, timestamptz, uuid, int);
drop function platform.business(uuid);
drop function platform.businesses(text, timestamptz, uuid, int);
drop function platform.cursor_of(timestamptz, uuid);
drop index users_created_id_idx;
drop index businesses_created_id_idx;
`,
    )
    .execute(db);
}
