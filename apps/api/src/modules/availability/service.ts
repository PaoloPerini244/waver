import type { TimeOff, timeOffInputSchema, WeeklyAvailability } from '@waver/shared';
import type { Kysely } from 'kysely';
import type { z } from 'zod';
import type { Database } from '../../db/schema.ts';
import { withTenant } from '../../db/tenant.ts';
import { AppError } from '../../http/errors.ts';
import { authorize, type Member } from '../businesses/policies.ts';
import { trackEvent } from '../metrics/events.ts';

const notFound = () => new AppError(404, 'NOT_FOUND', 'No encontrado');
const unknownResource = () =>
  new AppError(422, 'VALIDATION_ERROR', 'El recurso no existe en este negocio', [
    { path: ['resourceId'], message: 'Recurso inexistente' },
  ]);

const timeOffColumns = ['id', 'resource_id', 'starts_at', 'ends_at', 'reason'] as const;

function toTimeOff(row: {
  id: string;
  resource_id: string | null;
  starts_at: Date;
  ends_at: Date;
  reason: string | null;
}): TimeOff {
  return {
    id: row.id,
    resourceId: row.resource_id,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    reason: row.reason,
  };
}

async function resourceExists(trx: Kysely<Database>, id: string, { activeOnly = false } = {}) {
  const row = await trx
    .selectFrom('resources')
    .select('id')
    .where('id', '=', id)
    .$if(activeOnly, (qb) => qb.where('archived_at', 'is', null))
    .executeTakeFirst();
  return row !== undefined;
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;

/** Horarios semanales y bloqueos (el cálculo de horarios libres llega con el Hito 3). */
export function createAvailabilityService({ db }: { db: Kysely<Database> }) {
  const tenant = <T>(member: Member, fn: (trx: Kysely<Database>) => Promise<T>) =>
    withTenant(db, member, fn);

  return {
    async getWeekly(member: Member, resourceId: string): Promise<WeeklyAvailability> {
      authorize(member, 'availability:read');
      const rows = await tenant(member, async (trx) => {
        if (!(await resourceExists(trx, resourceId))) throw notFound();
        return trx
          .selectFrom('availability_rules')
          .select(['weekday', 'start_time', 'end_time'])
          .where('resource_id', '=', resourceId)
          .orderBy('weekday')
          .orderBy('start_time')
          .execute();
      });
      return {
        rules: rows.map((row) => ({
          weekday: row.weekday,
          startTime: row.start_time.slice(0, 5),
          endTime: row.end_time.slice(0, 5),
        })),
      };
    },

    /** Reemplaza el horario semanal entero del recurso. */
    async setWeekly(
      member: Member,
      resourceId: string,
      { rules }: WeeklyAvailability,
    ): Promise<void> {
      authorize(member, 'availability:write');
      await tenant(member, async (trx) => {
        if (!(await resourceExists(trx, resourceId, { activeOnly: true }))) throw notFound();
        await trx.deleteFrom('availability_rules').where('resource_id', '=', resourceId).execute();
        if (rules.length > 0) {
          await trx
            .insertInto('availability_rules')
            .values(
              rules.map((rule) => ({
                business_id: member.businessId,
                resource_id: resourceId,
                weekday: rule.weekday,
                start_time: rule.startTime,
                end_time: rule.endTime,
              })),
            )
            .execute();
          await trackEvent(trx, member.businessId, 'availability_set', { rules: rules.length });
        }
      });
    },

    /** Bloqueos que terminan después de `from` (por defecto, desde hoy). */
    async listTimeOff(
      member: Member,
      { from }: { from?: Date | undefined } = {},
    ): Promise<TimeOff[]> {
      authorize(member, 'timeOff:read');
      const since = from ?? new Date(Date.now() - 24 * 60 * 60_000);
      const rows = await tenant(member, (trx) =>
        trx
          .selectFrom('time_off')
          .select(timeOffColumns)
          .where('ends_at', '>', since)
          .orderBy('starts_at')
          .limit(500)
          .execute(),
      );
      return rows.map(toTimeOff);
    },

    async createTimeOff(
      member: Member,
      input: z.output<typeof timeOffInputSchema>,
    ): Promise<TimeOff> {
      authorize(member, 'timeOff:write', { resourceId: input.resourceId });
      const row = await tenant(member, async (trx) => {
        if (
          input.resourceId &&
          !(await resourceExists(trx, input.resourceId, { activeOnly: true }))
        ) {
          throw unknownResource();
        }
        return trx
          .insertInto('time_off')
          .values({
            business_id: member.businessId,
            resource_id: input.resourceId,
            starts_at: input.startsAt,
            ends_at: input.endsAt,
            reason: input.reason,
          })
          .returning(timeOffColumns)
          .executeTakeFirstOrThrow();
      });
      return toTimeOff(row);
    },

    async updateTimeOff(
      member: Member,
      id: string,
      input: z.output<typeof timeOffInputSchema>,
    ): Promise<TimeOff> {
      authorize(member, 'timeOff:write', { resourceId: input.resourceId });
      const row = await tenant(member, async (trx) => {
        const current = await trx
          .selectFrom('time_off')
          .select('resource_id')
          .where('id', '=', id)
          .executeTakeFirst();
        if (!current) throw notFound();
        authorize(member, 'timeOff:write', { resourceId: current.resource_id });
        if (
          input.resourceId &&
          !(await resourceExists(trx, input.resourceId, { activeOnly: true }))
        ) {
          throw unknownResource();
        }
        return trx
          .updateTable('time_off')
          .set({
            resource_id: input.resourceId,
            starts_at: input.startsAt,
            ends_at: input.endsAt,
            reason: input.reason,
          })
          .where('id', '=', id)
          .returning(timeOffColumns)
          .executeTakeFirstOrThrow();
      });
      return toTimeOff(row);
    },

    async deleteTimeOff(member: Member, id: string): Promise<void> {
      await tenant(member, async (trx) => {
        const current = await trx
          .selectFrom('time_off')
          .select('resource_id')
          .where('id', '=', id)
          .executeTakeFirst();
        if (!current) throw notFound();
        authorize(member, 'timeOff:write', { resourceId: current.resource_id });
        await trx.deleteFrom('time_off').where('id', '=', id).execute();
      });
    },
  };
}
