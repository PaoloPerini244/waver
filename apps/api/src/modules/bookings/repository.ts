import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';
import type { Interval, ResourceCalendar } from '../availability/slots.ts';
import { activeStatuses } from './transitions.ts';

type Db = Kysely<Database>;

/** Negocio activo con sus reglas de reserva, por slug (página pública) o por id. */
export function findBusinessWithSettings(db: Db, by: { slug: string } | { id: string }) {
  return db
    .selectFrom('businesses as bz')
    .innerJoin('business_settings as st', 'st.business_id', 'bz.id')
    .select([
      'bz.id',
      'bz.name',
      'bz.slug',
      'bz.timezone',
      'bz.currency',
      'bz.address',
      'st.min_notice_minutes',
      'st.max_advance_days',
      'st.slot_interval_minutes',
      'st.cancel_min_hours',
      'st.max_active_bookings_per_customer',
      'st.payment_mode',
      'st.deposit_kind',
      'st.deposit_value',
      'st.deposit_policy_text',
      'st.payment_window_minutes',
      'st.transfer_alias',
      'st.transfer_cbu',
      'st.transfer_holder',
    ])
    .where('bz.archived_at', 'is', null)
    .$if('slug' in by, (qb) => qb.where('bz.slug', '=', (by as { slug: string }).slug))
    .$if('id' in by, (qb) => qb.where('bz.id', '=', (by as { id: string }).id))
    .executeTakeFirst();
}
export type BusinessWithSettings = NonNullable<
  Awaited<ReturnType<typeof findBusinessWithSettings>>
>;

/** Servicio activo y, si se pide, que el recurso activo lo haga. */
export function findService(db: Db, businessId: string, serviceId: string) {
  return db
    .selectFrom('services')
    .select([
      'id',
      'name',
      'duration_minutes',
      'buffer_before_minutes',
      'buffer_after_minutes',
      'price_cents',
    ])
    .where('business_id', '=', businessId)
    .where('id', '=', serviceId)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
}
export type ServiceRow = NonNullable<Awaited<ReturnType<typeof findService>>>;

/** Recursos activos del negocio que hacen el servicio (todos, o solo `resourceId`). */
export async function resourcesForService(
  db: Db,
  businessId: string,
  serviceId: string,
  resourceId?: string,
) {
  return db
    .selectFrom('resources as r')
    .innerJoin('resource_services as rs', 'rs.resource_id', 'r.id')
    .select(['r.id', 'r.name'])
    .where('r.business_id', '=', businessId)
    .where('rs.service_id', '=', serviceId)
    .where('r.archived_at', 'is', null)
    .$call((qb) => (resourceId === undefined ? qb : qb.where('r.id', '=', resourceId)))
    .orderBy('r.position')
    .execute();
}

/**
 * Horario semanal y lo ocupado de cada recurso entre `from` y `to`: bloqueos del recurso y
 * de todo el negocio y, si `withBookings`, los rangos bloqueados de los turnos activos
 * (salvo `exceptBookingId`, el turno que se está reprogramando).
 */
export async function loadCalendars(
  db: Db,
  {
    businessId,
    resourceIds,
    from,
    to,
    withBookings,
    exceptBookingId,
  }: {
    businessId: string;
    resourceIds: string[];
    from: Date;
    to: Date;
    withBookings: boolean;
    exceptBookingId?: string;
  },
): Promise<ResourceCalendar[]> {
  if (resourceIds.length === 0) return [];
  const [rules, timeOff, bookings] = await Promise.all([
    db
      .selectFrom('availability_rules')
      .select(['resource_id', 'weekday', 'start_time', 'end_time'])
      .where('business_id', '=', businessId)
      .where('resource_id', 'in', resourceIds)
      .execute(),
    db
      .selectFrom('time_off')
      .select(['resource_id', 'starts_at', 'ends_at'])
      .where('business_id', '=', businessId)
      .where((eb) => eb.or([eb('resource_id', 'is', null), eb('resource_id', 'in', resourceIds)]))
      .where('starts_at', '<', to)
      .where('ends_at', '>', from)
      .execute(),
    withBookings
      ? db
          .selectFrom('bookings')
          .select([
            'resource_id',
            sql<Date>`lower(blocked_range)`.as('blocked_start'),
            sql<Date>`upper(blocked_range)`.as('blocked_end'),
          ])
          .where('business_id', '=', businessId)
          .where('resource_id', 'in', resourceIds)
          .where('status', 'in', activeStatuses)
          .where(sql<boolean>`blocked_range && tstzrange(${from}, ${to})`)
          .$call((qb) =>
            exceptBookingId === undefined ? qb : qb.where('id', '!=', exceptBookingId),
          )
          .execute()
      : Promise.resolve([]),
  ]);
  return resourceIds.map((resourceId) => {
    const busy: Interval[] = [
      ...timeOff
        .filter((t) => t.resource_id === null || t.resource_id === resourceId)
        .map((t) => ({ start: t.starts_at.getTime(), end: t.ends_at.getTime() })),
      ...bookings
        .filter((b) => b.resource_id === resourceId)
        .map((b) => ({
          start: new Date(b.blocked_start).getTime(),
          end: new Date(b.blocked_end).getTime(),
        })),
    ];
    return {
      resourceId,
      weekly: rules
        .filter((r) => r.resource_id === resourceId)
        .map((r) => ({
          weekday: r.weekday,
          startTime: r.start_time.slice(0, 5),
          endTime: r.end_time.slice(0, 5),
        })),
      busy,
    };
  });
}

/** Un turno con todo lo que se muestra: recurso, negocio, plazo de cancelación y cliente. */
export function bookingDetails(db: Db) {
  return db
    .selectFrom('bookings as b')
    .innerJoin('resources as r', 'r.id', 'b.resource_id')
    .innerJoin('businesses as bz', 'bz.id', 'b.business_id')
    .innerJoin('business_settings as st', 'st.business_id', 'b.business_id')
    .innerJoin('business_customers as c', 'c.id', 'b.business_customer_id')
    .select([
      'b.id',
      'b.business_id',
      'b.business_customer_id',
      'b.customer_user_id',
      'b.status',
      'b.source',
      'b.starts_at',
      'b.ends_at',
      'b.service_id',
      'b.service_name',
      'b.duration_minutes',
      'b.price_cents',
      'b.amount_due_cents',
      'b.payment_due_at',
      'b.resource_id',
      'r.name as resource_name',
      'b.custom_answers',
      'b.internal_notes',
      'b.cancelled_by',
      'b.cancelled_late',
      'b.cancel_reason',
      'b.version',
      'b.updated_at',
      'bz.name as business_name',
      'bz.slug as business_slug',
      'bz.timezone as business_timezone',
      'bz.address as business_address',
      'bz.currency as business_currency',
      'st.cancel_min_hours',
      'c.name as customer_name',
      'c.email as customer_email',
      'c.phone as customer_phone',
      'c.no_show_count as customer_no_show_count',
    ])
    .select((eb) => {
      const lastReceipt = () =>
        eb
          .selectFrom('payment_receipts as pr')
          .whereRef('pr.booking_id', '=', 'b.id')
          .orderBy('pr.created_at', 'desc')
          .limit(1);
      return [
        lastReceipt().select('pr.status').as('receipt_status'),
        lastReceipt().select('pr.reject_reason').as('receipt_reject_reason'),
      ];
    });
}
export type BookingRow = NonNullable<
  Awaited<ReturnType<ReturnType<typeof bookingDetails>['executeTakeFirst']>>
>;
