import type {
  CustomField,
  customFieldInputSchema,
  PublicBusiness,
  Resource,
  resourceInputSchema,
  Service,
  serviceInputSchema,
  updateCustomFieldInputSchema,
  updateResourceInputSchema,
  updateServiceInputSchema,
} from '@waver/shared';
import type { Kysely } from 'kysely';
import type { z } from 'zod';
import type { CustomFieldType, Database } from '../../db/schema.ts';
import { withTenant } from '../../db/tenant.ts';
import { AppError } from '../../http/errors.ts';
import { findFutureBookings } from '../bookings/future.ts';
import { authorize, type Member } from '../businesses/policies.ts';
import * as repo from './repository.ts';
import { trackEvent } from '../metrics/events.ts';

type ServiceRow = Awaited<ReturnType<typeof repo.listServices>>[number];
type ResourceRow = Awaited<ReturnType<typeof repo.listResources>>[number];
type FieldRow = Awaited<ReturnType<typeof repo.listCustomFields>>[number];

const notFound = () => new AppError(404, 'NOT_FOUND', 'No encontrado');
const iso = (date: Date | null) => date?.toISOString() ?? null;

/** Sin los datos internos del listado (archivado y orden) para la página pública. */
function omitListing<T extends { archivedAt: string | null; position: number }>(
  item: T,
): Omit<T, 'archivedAt' | 'position'> {
  const copy: Partial<T> = { ...item };
  delete copy.archivedAt;
  delete copy.position;
  return copy as Omit<T, 'archivedAt' | 'position'>;
}

function toService(row: ServiceRow): Service {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    durationMinutes: row.duration_minutes,
    bufferBeforeMinutes: row.buffer_before_minutes,
    bufferAfterMinutes: row.buffer_after_minutes,
    priceCents: Number(row.price_cents),
    position: row.position,
    archivedAt: iso(row.archived_at),
  };
}

function toResource(row: ResourceRow): Resource {
  return {
    id: row.id,
    name: row.name,
    position: row.position,
    archivedAt: iso(row.archived_at),
    serviceIds: row.service_ids,
  };
}

function toCustomField(row: FieldRow): CustomField {
  return {
    id: row.id,
    label: row.label,
    type: row.type.toUpperCase() as CustomField['type'],
    options: row.options,
    required: row.required,
    position: row.position,
    archivedAt: iso(row.archived_at),
  };
}

async function resourceById(trx: Kysely<Database>, businessId: string, id: string) {
  const row = (await repo.listResources(trx, businessId)).find((r) => r.id === id);
  if (!row) throw notFound();
  return toResource(row);
}

export type CatalogService = ReturnType<typeof createCatalogService>;

export function createCatalogService({
  db,
  now = () => new Date(),
}: {
  db: Kysely<Database>;
  now?: () => Date;
}) {
  const tenant = <T>(member: Member, fn: (trx: Kysely<Database>) => Promise<T>) =>
    withTenant(db, member, fn);

  async function assertNoFutureBookings(
    trx: Kysely<Database>,
    filter: { resourceId?: string; serviceId?: string },
  ) {
    const future = await findFutureBookings(trx, filter);
    if (future.length > 0) {
      throw new AppError(
        409,
        'HAS_FUTURE_BOOKINGS',
        'Tiene turnos futuros: reasignalos o cancelalos antes',
        future,
      );
    }
  }

  return {
    // Servicios.
    async listServices(member: Member): Promise<Service[]> {
      authorize(member, 'catalog:read');
      return (await tenant(member, (trx) => repo.listServices(trx, member.businessId))).map(
        toService,
      );
    },

    async createService(
      member: Member,
      input: z.output<typeof serviceInputSchema>,
    ): Promise<Service> {
      authorize(member, 'catalog:write');
      const row = await tenant(member, async (trx) => {
        const created = await trx
          .insertInto('services')
          .values({
            business_id: member.businessId,
            name: input.name,
            description: input.description,
            duration_minutes: input.durationMinutes,
            buffer_before_minutes: input.bufferBeforeMinutes,
            buffer_after_minutes: input.bufferAfterMinutes,
            price_cents: input.priceCents,
            position: input.position,
          })
          .returning(repo.serviceColumns)
          .executeTakeFirstOrThrow();
        await trackEvent(trx, member.businessId, 'service_created');
        return created;
      });
      return toService(row);
    },

    async updateService(
      member: Member,
      id: string,
      input: z.output<typeof updateServiceInputSchema>,
    ): Promise<Service> {
      authorize(member, 'catalog:write');
      const row = await tenant(member, (trx) =>
        trx
          .updateTable('services')
          .set({
            ...(input.name !== undefined && { name: input.name }),
            ...(input.description !== undefined && { description: input.description }),
            ...(input.durationMinutes !== undefined && { duration_minutes: input.durationMinutes }),
            ...(input.bufferBeforeMinutes !== undefined && {
              buffer_before_minutes: input.bufferBeforeMinutes,
            }),
            ...(input.bufferAfterMinutes !== undefined && {
              buffer_after_minutes: input.bufferAfterMinutes,
            }),
            ...(input.priceCents !== undefined && { price_cents: input.priceCents }),
            ...(input.position !== undefined && { position: input.position }),
            updated_at: now(),
          })
          .where('id', '=', id)
          .returning(repo.serviceColumns)
          .executeTakeFirst(),
      );
      if (!row) throw notFound();
      return toService(row);
    },

    async archiveService(member: Member, id: string): Promise<void> {
      authorize(member, 'catalog:write');
      await tenant(member, async (trx) => {
        await assertNoFutureBookings(trx, { serviceId: id });
        const result = await trx
          .updateTable('services')
          .set({ archived_at: now(), updated_at: now() })
          .where('id', '=', id)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) throw notFound();
      });
    },

    // Recursos (personas, sillas, salas…).
    async listResources(member: Member): Promise<Resource[]> {
      authorize(member, 'catalog:read');
      return (await tenant(member, (trx) => repo.listResources(trx, member.businessId))).map(
        toResource,
      );
    },

    async createResource(
      member: Member,
      input: z.output<typeof resourceInputSchema>,
    ): Promise<Resource> {
      authorize(member, 'catalog:write');
      const row = await tenant(member, (trx) =>
        trx
          .insertInto('resources')
          .values({ business_id: member.businessId, name: input.name, position: input.position })
          .returning(['id', 'name', 'position', 'archived_at'])
          .executeTakeFirstOrThrow(),
      );
      return toResource({ ...row, service_ids: [] });
    },

    async updateResource(
      member: Member,
      id: string,
      input: z.output<typeof updateResourceInputSchema>,
    ): Promise<Resource> {
      authorize(member, 'catalog:write');
      return tenant(member, async (trx) => {
        const result = await trx
          .updateTable('resources')
          .set({ ...input, updated_at: now() })
          .where('id', '=', id)
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) throw notFound();
        return resourceById(trx, member.businessId, id);
      });
    },

    /** Qué servicios hace el recurso (reemplaza la lista entera). */
    async setResourceServices(member: Member, id: string, serviceIds: string[]): Promise<Resource> {
      authorize(member, 'catalog:write');
      return tenant(member, async (trx) => {
        const resource = await trx
          .selectFrom('resources')
          .select('id')
          .where('id', '=', id)
          .executeTakeFirst();
        if (!resource) throw notFound();
        const unique = [...new Set(serviceIds)];
        if (unique.length > 0) {
          const found = await trx
            .selectFrom('services')
            .select('id')
            .where('id', 'in', unique)
            .execute();
          if (found.length !== unique.length) {
            throw new AppError(
              422,
              'VALIDATION_ERROR',
              'Hay servicios que no existen en este negocio',
              [{ path: ['serviceIds'], message: 'Servicio inexistente' }],
            );
          }
        }
        await trx.deleteFrom('resource_services').where('resource_id', '=', id).execute();
        if (unique.length > 0) {
          await trx
            .insertInto('resource_services')
            .values(
              unique.map((serviceId) => ({
                business_id: member.businessId,
                resource_id: id,
                service_id: serviceId,
              })),
            )
            .execute();
        }
        return resourceById(trx, member.businessId, id);
      });
    },

    async archiveResource(member: Member, id: string): Promise<void> {
      authorize(member, 'catalog:write');
      await tenant(member, async (trx) => {
        await assertNoFutureBookings(trx, { resourceId: id });
        const result = await trx
          .updateTable('resources')
          .set({ archived_at: now(), updated_at: now() })
          .where('id', '=', id)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) throw notFound();
      });
    },

    // Campos personalizados: lo que el negocio le pregunta al cliente al reservar.
    async listCustomFields(member: Member): Promise<CustomField[]> {
      authorize(member, 'catalog:read');
      return (await tenant(member, (trx) => repo.listCustomFields(trx, member.businessId))).map(
        toCustomField,
      );
    },

    async createCustomField(
      member: Member,
      input: z.output<typeof customFieldInputSchema>,
    ): Promise<CustomField> {
      authorize(member, 'catalog:write');
      const row = await tenant(member, (trx) =>
        trx
          .insertInto('custom_fields')
          .values({
            business_id: member.businessId,
            label: input.label,
            type: input.type.toLowerCase() as CustomFieldType,
            options: input.options ? JSON.stringify(input.options) : null,
            required: input.required,
            position: input.position,
          })
          .returning(repo.customFieldColumns)
          .executeTakeFirstOrThrow(),
      );
      return toCustomField(row);
    },

    async updateCustomField(
      member: Member,
      id: string,
      input: z.output<typeof updateCustomFieldInputSchema>,
    ): Promise<CustomField> {
      authorize(member, 'catalog:write');
      return tenant(member, async (trx) => {
        const current = await trx
          .selectFrom('custom_fields')
          .select('type')
          .where('id', '=', id)
          .executeTakeFirst();
        if (!current) throw notFound();
        if (input.options && current.type !== 'select') {
          throw new AppError(
            422,
            'VALIDATION_ERROR',
            'Las opciones van solo en las preguntas de tipo lista',
            [{ path: ['options'], message: 'Solo para tipo lista' }],
          );
        }
        const row = await trx
          .updateTable('custom_fields')
          .set({
            ...(input.label !== undefined && { label: input.label }),
            ...(input.options !== undefined && { options: JSON.stringify(input.options) }),
            ...(input.required !== undefined && { required: input.required }),
            ...(input.position !== undefined && { position: input.position }),
            updated_at: now(),
          })
          .where('id', '=', id)
          .returning(repo.customFieldColumns)
          .executeTakeFirstOrThrow();
        return toCustomField(row);
      });
    },

    async archiveCustomField(member: Member, id: string): Promise<void> {
      authorize(member, 'catalog:write');
      const result = await tenant(member, (trx) =>
        trx
          .updateTable('custom_fields')
          .set({ archived_at: now(), updated_at: now() })
          .where('id', '=', id)
          .where('archived_at', 'is', null)
          .executeTakeFirst(),
      );
      if (result.numUpdatedRows === 0n) throw notFound();
    },

    /** Lo activo del catálogo para la página pública (datos públicos, sin sesión). */
    async publicCatalog(businessId: string): Promise<Omit<PublicBusiness, 'business'>> {
      const [services, resources, fields] = await Promise.all([
        repo.listServices(db, businessId, { activeOnly: true }),
        repo.listResources(db, businessId, { activeOnly: true }),
        repo.listCustomFields(db, businessId, { activeOnly: true }),
      ]);
      return {
        services: services.map((row) => omitListing(toService(row))),
        resources: resources.map((row) => ({
          id: row.id,
          name: row.name,
          serviceIds: row.service_ids,
        })),
        customFields: fields.map((row) => omitListing(toCustomField(row))),
      };
    },
  };
}
