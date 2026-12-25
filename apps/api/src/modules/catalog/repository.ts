import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';

type Db = Kysely<Database>;

export const serviceColumns = [
  'id',
  'name',
  'description',
  'duration_minutes',
  'buffer_before_minutes',
  'buffer_after_minutes',
  'price_cents',
  'position',
  'archived_at',
] as const;

export const customFieldColumns = [
  'id',
  'label',
  'type',
  'options',
  'required',
  'position',
  'archived_at',
] as const;

export function listServices(db: Db, businessId: string, { activeOnly = false } = {}) {
  return db
    .selectFrom('services')
    .select(serviceColumns)
    .where('business_id', '=', businessId)
    .$if(activeOnly, (qb) => qb.where('archived_at', 'is', null))
    .orderBy('position')
    .orderBy('name')
    .execute();
}

/** Recursos con los servicios que hace cada uno. */
export function listResources(db: Db, businessId: string, { activeOnly = false } = {}) {
  return db
    .selectFrom('resources')
    .select((eb) => [
      'resources.id',
      'resources.name',
      'resources.position',
      'resources.archived_at',
      eb.fn
        .coalesce(
          eb
            .selectFrom('resource_services')
            .select(sql<string[]>`array_agg(service_id order by service_id)`.as('ids'))
            .whereRef('resource_services.resource_id', '=', 'resources.id'),
          sql<string[]>`'{}'::uuid[]`,
        )
        .as('service_ids'),
    ])
    .where('resources.business_id', '=', businessId)
    .$if(activeOnly, (qb) => qb.where('resources.archived_at', 'is', null))
    .orderBy('resources.position')
    .orderBy('resources.name')
    .execute();
}

export function listCustomFields(db: Db, businessId: string, { activeOnly = false } = {}) {
  return db
    .selectFrom('custom_fields')
    .select(customFieldColumns)
    .where('business_id', '=', businessId)
    .$if(activeOnly, (qb) => qb.where('archived_at', 'is', null))
    .orderBy('position')
    .orderBy('created_at')
    .execute();
}
