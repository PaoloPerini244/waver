import type { Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';
import { activeStatuses } from './transitions.ts';

export interface FutureBooking {
  id: string;
  startsAt: string;
}

/**
 * Turnos futuros activos de un recurso o servicio: con alguno, no se puede archivar
 * (`409 HAS_FUTURE_BOOKINGS`). Corre dentro de la transacción del negocio (con RLS).
 */
export async function findFutureBookings(
  trx: Kysely<Database>,
  { resourceId, serviceId }: { resourceId?: string; serviceId?: string },
): Promise<FutureBooking[]> {
  if (resourceId === undefined && serviceId === undefined) return [];
  const rows = await trx
    .selectFrom('bookings')
    .select(['id', 'starts_at'])
    .where('status', 'in', activeStatuses)
    .where('starts_at', '>', new Date())
    .$call((qb) => (resourceId === undefined ? qb : qb.where('resource_id', '=', resourceId)))
    .$call((qb) => (serviceId === undefined ? qb : qb.where('service_id', '=', serviceId)))
    .orderBy('starts_at')
    .limit(20)
    .execute();
  return rows.map((row) => ({ id: row.id, startsAt: row.starts_at.toISOString() }));
}
