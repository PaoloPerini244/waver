import { sql, type Kysely } from 'kysely';

// Fichas de clientes por negocio y turnos (ver 🗄️ Base de datos › Turnos y pagos,
// › Turnos: estados y › Restricción contra el doble turno). El doble turno lo impide la base:
// una restricción de exclusión sobre el rango bloqueado (turno + preparación) de los turnos activos.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create extension if not exists btree_gist;

create table business_customers (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  user_id uuid references users (id) on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  email citext check (char_length(email) <= 254),
  phone text check (char_length(phone) <= 30),
  notes text check (char_length(notes) <= 2000),
  blocked_at timestamptz,
  no_show_count integer not null default 0 check (no_show_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, user_id)
);
create index business_customers_email_idx on business_customers (business_id, email);
create index business_customers_name_idx on business_customers (business_id, lower(name));
create index business_customers_user_id_idx on business_customers (user_id);

create table bookings (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  business_customer_id uuid not null,
  customer_user_id uuid references users (id) on delete set null,
  service_id uuid not null,
  resource_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  blocked_range tstzrange not null,
  status text not null check (
    status in ('pending_payment', 'confirmed', 'completed', 'no_show', 'cancelled', 'expired')
  ),
  source text not null check (source in ('online', 'staff')),
  service_name text not null,
  duration_minutes integer not null check (duration_minutes > 0),
  price_cents bigint not null check (price_cents >= 0),
  amount_due_cents bigint not null default 0 check (amount_due_cents >= 0),
  payment_due_at timestamptz,
  custom_answers jsonb not null default '{}',
  internal_notes text check (char_length(internal_notes) <= 2000),
  access_token_hash text unique,
  idempotency_key text check (char_length(idempotency_key) <= 100),
  cancelled_by text check (cancelled_by in ('customer', 'business')),
  cancelled_late boolean not null default false,
  cancel_reason text check (char_length(cancel_reason) <= 500),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (starts_at < ends_at),
  check (blocked_range @> tstzrange(starts_at, ends_at)),
  foreign key (business_id, business_customer_id)
    references business_customers (business_id, id) on delete cascade,
  foreign key (business_id, service_id) references services (business_id, id),
  foreign key (business_id, resource_id) references resources (business_id, id),
  unique (customer_user_id, idempotency_key),
  constraint bookings_no_overlap exclude using gist (
    resource_id with =,
    blocked_range with &&
  ) where (status in ('pending_payment', 'confirmed'))
);
create index bookings_business_starts_idx on bookings (business_id, starts_at);
create index bookings_business_resource_starts_idx on bookings (business_id, resource_id, starts_at);
create index bookings_business_service_idx on bookings (business_id, service_id);
create index bookings_customer_user_idx on bookings (customer_user_id, starts_at desc);
create index bookings_business_customer_idx on bookings (business_customer_id, starts_at desc);
create index bookings_business_updated_idx on bookings (business_id, updated_at);
create index bookings_payment_due_idx on bookings (payment_due_at) where status = 'pending_payment';
create index bookings_confirmed_starts_idx on bookings (starts_at) where status = 'confirmed';
create index bookings_confirmed_ends_idx on bookings (ends_at) where status = 'confirmed';

grant select, insert, update on business_customers, bookings to turnok_app;
`,
    )
    .execute(db);

  for (const table of ['business_customers', 'bookings']) {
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
  await sql`drop table bookings, business_customers`.execute(db);
}
