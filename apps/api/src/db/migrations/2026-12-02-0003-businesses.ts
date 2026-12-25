import { sql, type Kysely } from 'kysely';

// Negocio y catálogo (ver 🗄️ Base de datos › Negocio y › Catálogo y disponibilidad), con RLS
// como segunda capa del aislamiento entre negocios (› Aislamiento entre negocios).
// Los ids de recurso van con FK compuesta (business_id, resource_id): la base no deja
// mezclar un recurso de un negocio con datos de otro.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create table businesses (
  id uuid primary key default uuidv7(),
  slug citext not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name text not null check (char_length(name) between 1 and 80),
  description text check (char_length(description) <= 1000),
  address text check (char_length(address) <= 200),
  phone text check (char_length(phone) <= 30),
  timezone text not null default 'America/Argentina/Buenos_Aires' check (char_length(timezone) <= 64),
  currency char(3) not null default 'ARS',
  booking_info_text text check (char_length(booking_info_text) <= 2000),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table files (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  uploaded_by uuid references users (id) on delete set null,
  kind text not null check (kind in ('business_photo', 'receipt')),
  storage_key text not null unique,
  content_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  status text not null default 'pending' check (status in ('pending', 'uploaded', 'ready')),
  created_at timestamptz not null default now()
);
create index files_business_id_idx on files (business_id);
create index files_uploaded_by_idx on files (uploaded_by);
create index files_pending_idx on files (status, created_at) where status = 'pending';

alter table businesses add column photo_file_id uuid references files (id) on delete set null;
create index businesses_photo_file_id_idx on businesses (photo_file_id);

create table business_settings (
  business_id uuid primary key references businesses (id) on delete cascade,
  min_notice_minutes integer not null default 60 check (min_notice_minutes between 0 and 43200),
  max_advance_days integer not null default 60 check (max_advance_days between 1 and 365),
  slot_interval_minutes integer not null default 15 check (slot_interval_minutes between 5 and 240),
  cancel_min_hours integer not null default 24 check (cancel_min_hours between 0 and 720),
  max_active_bookings_per_customer integer not null default 3
    check (max_active_bookings_per_customer between 1 and 50),
  payment_mode text not null default 'none' check (payment_mode in ('none', 'deposit', 'full')),
  deposit_kind text check (deposit_kind in ('amount', 'percent')),
  deposit_value bigint check (deposit_value > 0),
  deposit_policy_text text check (char_length(deposit_policy_text) <= 1000),
  payment_window_minutes integer not null default 60 check (payment_window_minutes between 15 and 1440),
  transfer_alias text check (char_length(transfer_alias) between 6 and 20),
  transfer_cbu text check (transfer_cbu ~ '^[0-9]{22}$'),
  transfer_holder text check (char_length(transfer_holder) between 1 and 80),
  updated_at timestamptz not null default now(),
  constraint business_settings_deposit_check check (
    payment_mode <> 'deposit'
    or (deposit_kind is not null and deposit_value is not null
        and (deposit_kind = 'amount' or deposit_value <= 100))
  ),
  constraint business_settings_transfer_check check (
    payment_mode = 'none'
    or ((transfer_alias is not null or transfer_cbu is not null) and transfer_holder is not null)
  )
);

create table business_slug_history (
  old_slug citext primary key,
  business_id uuid not null references businesses (id) on delete cascade,
  changed_at timestamptz not null default now()
);
create index business_slug_history_business_id_idx on business_slug_history (business_id);

create table services (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text check (char_length(description) <= 500),
  duration_minutes integer not null check (duration_minutes > 0 and duration_minutes <= 720),
  buffer_before_minutes integer not null default 0 check (buffer_before_minutes between 0 and 240),
  buffer_after_minutes integer not null default 0 check (buffer_after_minutes between 0 and 240),
  price_cents bigint not null default 0 check (price_cents >= 0),
  position integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);

create table resources (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  position integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id)
);

create table resource_services (
  business_id uuid not null,
  resource_id uuid not null,
  service_id uuid not null,
  primary key (resource_id, service_id),
  foreign key (business_id, resource_id) references resources (business_id, id) on delete cascade,
  foreign key (business_id, service_id) references services (business_id, id) on delete cascade
);
create index resource_services_business_resource_idx on resource_services (business_id, resource_id);
create index resource_services_business_service_idx on resource_services (business_id, service_id);

create table business_members (
  business_id uuid not null references businesses (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  role text not null check (role in ('admin', 'staff')),
  resource_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (business_id, user_id),
  foreign key (business_id, resource_id) references resources (business_id, id)
);
create index business_members_user_id_idx on business_members (user_id);
create index business_members_resource_idx on business_members (business_id, resource_id);

create table invitations (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  email citext not null check (char_length(email) <= 254),
  role text not null check (role in ('admin', 'staff')),
  resource_id uuid,
  token_hash text unique,
  invited_by uuid references users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (business_id, resource_id) references resources (business_id, id) on delete cascade
);
create index invitations_business_id_idx on invitations (business_id, created_at desc);
create index invitations_resource_idx on invitations (business_id, resource_id);
create index invitations_invited_by_idx on invitations (invited_by);

create table availability_rules (
  id uuid primary key default uuidv7(),
  business_id uuid not null,
  resource_id uuid not null,
  weekday smallint not null check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  check (start_time < end_time),
  foreign key (business_id, resource_id) references resources (business_id, id) on delete cascade
);
create index availability_rules_lookup_idx on availability_rules (business_id, resource_id, weekday);

create table time_off (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  resource_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  check (starts_at < ends_at),
  foreign key (business_id, resource_id) references resources (business_id, id) on delete cascade
);
create index time_off_lookup_idx on time_off (business_id, resource_id, starts_at);

create table custom_fields (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  label text not null check (char_length(label) between 1 and 80),
  type text not null check (type in ('text', 'number', 'select', 'date')),
  options jsonb check (
    (type = 'select' and jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 1 and 50)
    or (type <> 'select' and options is null)
  ),
  required boolean not null default false,
  position integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index custom_fields_business_id_idx on custom_fields (business_id, position);
create index services_business_id_idx on services (business_id, position);
create index resources_business_id_idx on resources (business_id, position);

-- Rol con el que la API trabaja dentro de un negocio (set local role): no es dueño de las
-- tablas, así que las políticas de RLS se le aplican.
do $$
begin
  if not exists (select from pg_roles where rolname = 'turnok_app') then
    create role turnok_app nologin;
  end if;
  execute format('grant turnok_app to %I', current_user);
end
$$;
grant usage on schema public to turnok_app;
grant select (id, name, email) on users to turnok_app;
grant select, update on businesses to turnok_app;
grant select, insert, update, delete on
  files, business_settings, business_slug_history, services, resources, resource_services,
  business_members, invitations, availability_rules, time_off, custom_fields
to turnok_app;
`,
    )
    .execute(db);

  for (const table of [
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
  ]) {
    await sql
      .raw(
        `alter table ${table} enable row level security;
create policy ${table}_tenant on ${table} to turnok_app
  using (business_id = (select nullif(current_setting('app.business_id', true), '')::uuid))
  with check (business_id = (select nullif(current_setting('app.business_id', true), '')::uuid));`,
      )
      .execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
drop table custom_fields, time_off, availability_rules, invitations, business_members,
  resource_services, resources, services, business_slug_history, business_settings;
alter table businesses drop column photo_file_id;
drop table files, businesses;
revoke usage on schema public from turnok_app;
revoke select (id, name, email) on users from turnok_app;
`,
    )
    .execute(db);
}
