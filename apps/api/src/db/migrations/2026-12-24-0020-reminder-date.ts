import { sql, type Kysely } from 'kysely';

// El recordatorio es único por turno, tipo **y fecha del turno**: si se reprograma después de
// haberlo mandado, corresponde otro para la fecha nueva.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table notifications_sent add column starts_at timestamptz`.execute(db);
  await sql`
    update notifications_sent n set starts_at = b.starts_at from bookings b where b.id = n.booking_id
  `.execute(db);
  await sql`
    alter table notifications_sent
      alter column starts_at set not null,
      drop constraint notifications_sent_booking_id_kind_key,
      add constraint notifications_sent_booking_kind_date_key unique (booking_id, kind, starts_at)
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    delete from notifications_sent a using notifications_sent b
    where a.booking_id = b.booking_id and a.kind = b.kind and a.id < b.id
  `.execute(db);
  await sql`
    alter table notifications_sent
      drop constraint notifications_sent_booking_kind_date_key,
      drop column starts_at,
      add constraint notifications_sent_booking_id_kind_key unique (booking_id, kind)
  `.execute(db);
}
