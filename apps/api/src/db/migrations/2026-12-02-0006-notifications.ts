import { sql, type Kysely } from 'kysely';

// Avisos enviados y métricas de producto (ver 🗄️ Base de datos › Avisos, auditoría y métricas).
// `notifications_sent` es la llave contra los duplicados: un aviso por turno y tipo, aunque la
// tarea corra dos veces a la vez. `product_events` solo se agrega y no guarda datos personales.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create table notifications_sent (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  booking_id uuid not null references bookings (id) on delete cascade,
  kind text not null check (kind in ('reminder_24h')),
  sent_at timestamptz not null default now(),
  unique (booking_id, kind)
);
create index notifications_sent_business_idx on notifications_sent (business_id);

create table product_events (
  id bigint generated always as identity primary key,
  business_id uuid not null references businesses (id) on delete cascade,
  name text not null check (name in (
    'business_created', 'service_created', 'availability_set', 'booking_created',
    'booking_cancelled'
  )),
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index product_events_name_created_idx on product_events (name, created_at);
create index product_events_business_idx on product_events (business_id);

grant select on notifications_sent to turnok_app;
grant insert on product_events to turnok_app;
`,
    )
    .execute(db);

  for (const table of ['notifications_sent', 'product_events']) {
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
  await sql`drop table product_events, notifications_sent`.execute(db);
}
