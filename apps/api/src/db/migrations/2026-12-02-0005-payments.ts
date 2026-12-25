import { sql, type Kysely } from 'kysely';

// Comprobantes de pago y auditoría (ver 🗄️ Base de datos › Turnos y pagos y 🔐 Seguridad ›
// Auditoría). Un solo comprobante activo (en revisión o aprobado) por turno; la auditoría
// solo se agrega: el rol del negocio puede leer e insertar, nunca cambiar ni borrar.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql
    .raw(
      `
create table payment_receipts (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  booking_id uuid not null references bookings (id) on delete cascade,
  file_id uuid not null references files (id),
  status text not null default 'pending_review'
    check (status in ('pending_review', 'approved', 'rejected')),
  reviewed_by uuid references users (id) on delete set null,
  reviewed_at timestamptz,
  reject_reason text check (char_length(reject_reason) <= 500),
  created_at timestamptz not null default now()
);
create unique index payment_receipts_active_idx on payment_receipts (booking_id)
  where status in ('pending_review', 'approved');
create index payment_receipts_review_idx on payment_receipts (business_id, status)
  where status = 'pending_review';
create index payment_receipts_file_idx on payment_receipts (file_id);

create table audit_log (
  id uuid primary key default uuidv7(),
  business_id uuid not null references businesses (id) on delete cascade,
  actor_user_id uuid references users (id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_business_created_idx on audit_log (business_id, created_at desc);

grant select, insert, update on payment_receipts to turnok_app;
grant select, insert on audit_log to turnok_app;
`,
    )
    .execute(db);

  for (const table of ['payment_receipts', 'audit_log']) {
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
  await sql`drop table audit_log, payment_receipts`.execute(db);
}
