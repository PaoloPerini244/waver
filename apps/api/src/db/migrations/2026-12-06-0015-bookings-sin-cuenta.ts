import { sql, type Kysely } from 'kysely';

// Reservas sin cuenta (reemplaza D11): sin usuario, la clave de idempotencia se cuenta por
// negocio (la única por `(customer_user_id, idempotency_key)` no frena nada con el usuario nulo).
// Aditiva: `customer_user_id` queda para los turnos viejos.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create unique index bookings_business_idempotency_key
      on bookings (business_id, idempotency_key)
      where idempotency_key is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index bookings_business_idempotency_key`.execute(db);
}
