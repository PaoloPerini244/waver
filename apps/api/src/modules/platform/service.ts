import {
  platformAuditRowSchema,
  platformBusinessRowSchema,
  platformBusinessSchema,
  platformOperationSchema,
  platformPrivacySchema,
  platformSecuritySchema,
  platformSummarySchema,
  platformUserRowSchema,
  type PlatformAuditQuery,
  type PlatformAuditRow,
  type PlatformBusiness,
  type PlatformBusinessRow,
  type PlatformListQuery,
  type PlatformOperation,
  type PlatformPrivacy,
  type PlatformSecurity,
  type PlatformSummary,
  type PlatformUserRow,
} from '@waver/shared';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Database } from '../../db/schema.ts';
import { recordPlatformEvent, type PlatformEventInput, type PlatformEventKind } from './events.ts';

export interface PlatformServiceDeps {
  db: Kysely<Database>;
  logger: Pick<Logger, 'warn'>;
  /** Commit desplegado (`RENDER_GIT_COMMIT`). */
  version?: string | undefined;
  /** Backups de la base (D54: en pausa mientras sea una demo). */
  backups?: 'paused' | 'active';
}

/** Tope de la base en el plan gratis de Neon (0,5 GB), que también guarda los archivos (D48). */
export const DATABASE_LIMIT_BYTES = 512 * 1024 * 1024;

export type PlatformService = ReturnType<typeof createPlatformService>;

export interface PlatformPage<T> {
  data: T[];
  nextCursor: string | null;
}

const businessRows = z.array(platformBusinessRowSchema.extend({ cursor: z.string() }));
const userRows = z.array(platformUserRowSchema.extend({ cursor: z.string() }));
const auditRows = z.array(platformAuditRowSchema.extend({ cursor: z.string() }));

/** Comienzo de un día de Argentina (UTC-3, sin horario de verano). */
const dayStart = (day: string, plusDays = 0) =>
  new Date(Date.parse(`${day}T00:00:00-03:00`) + plusDays * 86_400_000);

/** Página de `limit` filas: la función de la base trae una de más para saber si sigue. */
function toPage<T extends { cursor: string }>(
  rows: T[],
  limit: number,
): PlatformPage<Omit<T, 'cursor'>> {
  const data = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? (data.at(-1)?.cursor ?? null) : null;
  return {
    data: data.map((row) => {
      const { cursor, ...rest } = row;
      void cursor;
      return rest;
    }),
    nextCursor,
  };
}

function cursorArgs(cursor: string | undefined) {
  const [at, id] = cursor ? cursor.split('_') : [];
  return { at: at ?? null, id: id ?? null };
}

/**
 * Lecturas de toda la plataforma (solo lectura). Cada una deja `platform.view` en
 * `platform_audit_log` en la misma transacción: si no se puede auditar, no se muestra.
 */
export function createPlatformService({
  db,
  logger,
  version,
  backups = 'paused',
}: PlatformServiceDeps) {
  const startedAt = Date.now();
  /** Una función de la base que devuelve un JSON, validado con su esquema. */
  const readJson = async <T>(trx: Transaction<Database>, fn: string, schema: z.ZodType<T>) => {
    const { rows } = await sql<{ value: unknown }>`select ${sql.raw(fn)}() as value`.execute(trx);
    return schema.parse(rows[0]?.value);
  };

  const audited = <T>(
    actorUserId: string,
    data: Record<string, unknown>,
    read: (trx: Transaction<Database>) => Promise<T>,
  ) =>
    db.transaction().execute(async (trx) => {
      await trx
        .insertInto('platform_audit_log')
        .values({ actor_user_id: actorUserId, action: 'platform.view', data: JSON.stringify(data) })
        .execute();
      return read(trx);
    });

  /** Lo que queda en la auditoría de una lista: la sección y los filtros. */
  const listAudit = (section: string, { query, cursor }: PlatformListQuery) => ({
    section,
    ...(query === undefined ? {} : { query }),
    ...(cursor === undefined ? {} : { cursor }),
  });

  return {
    async summary(actorUserId: string): Promise<PlatformSummary> {
      return audited(actorUserId, { section: 'summary' }, async (trx) => {
        const { rows } = await sql<{
          summary: unknown;
        }>`select platform.summary() as summary`.execute(trx);
        return platformSummarySchema.parse(rows[0]?.summary);
      });
    },

    async businesses(
      actorUserId: string,
      input: PlatformListQuery,
    ): Promise<PlatformPage<PlatformBusinessRow>> {
      return audited(actorUserId, listAudit('businesses', input), async (trx) => {
        const { at, id } = cursorArgs(input.cursor);
        const { rows } = await sql<{ page: unknown }>`
          select platform.businesses(${input.query ?? null}, ${at}::timestamptz, ${id}::uuid,
            ${input.limit + 1}) as page`.execute(trx);
        return toPage(businessRows.parse(rows[0]?.page), input.limit);
      });
    },

    /** Detalle de un negocio; `null` si no existe. */
    async business(actorUserId: string, businessId: string): Promise<PlatformBusiness | null> {
      return audited(actorUserId, { section: 'business', businessId }, async (trx) => {
        const { rows } = await sql<{
          business: unknown;
        }>`select platform.business(${businessId}::uuid) as business`.execute(trx);
        const business = rows[0]?.business;
        return business ? platformBusinessSchema.parse(business) : null;
      });
    },

    async users(
      actorUserId: string,
      input: PlatformListQuery,
    ): Promise<PlatformPage<PlatformUserRow>> {
      return audited(actorUserId, listAudit('users', input), async (trx) => {
        const { at, id } = cursorArgs(input.cursor);
        const { rows } = await sql<{ page: unknown }>`
          select platform.users(${input.query ?? null}, ${at}::timestamptz, ${id}::uuid,
            ${input.limit + 1}) as page`.execute(trx);
        return toPage(userRows.parse(rows[0]?.page), input.limit);
      });
    },

    async security(actorUserId: string): Promise<PlatformSecurity> {
      return audited(actorUserId, { section: 'security' }, (trx) =>
        readJson(trx, 'platform.security', platformSecuritySchema),
      );
    },

    async audit(
      actorUserId: string,
      input: PlatformAuditQuery,
    ): Promise<PlatformPage<PlatformAuditRow>> {
      const { cursor, limit, ...filters } = input;
      const auditData = {
        section: 'audit',
        ...filters,
        ...(cursor === undefined ? {} : { cursor }),
      };
      return audited(actorUserId, auditData, async (trx) => {
        const { at, id } = cursorArgs(cursor);
        const from = filters.from ? dayStart(filters.from) : null;
        const to = filters.to ? dayStart(filters.to, 1) : null;
        const { rows } = await sql<{ page: unknown }>`
          select platform.audit(${filters.scope ?? null}, ${filters.action ?? null},
            ${filters.businessId ?? null}::uuid, ${filters.actor ?? null},
            ${from}::timestamptz, ${to}::timestamptz,
            ${at}::timestamptz, ${id}::uuid, ${limit + 1}) as page`.execute(trx);
        return toPage(auditRows.parse(rows[0]?.page), limit);
      });
    },

    async operation(actorUserId: string): Promise<PlatformOperation> {
      return audited(actorUserId, { section: 'operation' }, async (trx) => {
        const fromDb = await readJson(
          trx,
          'platform.operation',
          platformOperationSchema.omit({ api: true, backups: true }).extend({
            database: platformOperationSchema.shape.database.omit({ limitBytes: true }),
          }),
        );
        return {
          ...fromDb,
          database: { ...fromDb.database, limitBytes: DATABASE_LIMIT_BYTES },
          api: {
            version: version ?? null,
            uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          },
          backups,
        };
      });
    },

    async privacy(actorUserId: string): Promise<PlatformPrivacy> {
      return audited(actorUserId, { section: 'privacy' }, (trx) =>
        readJson(trx, 'platform.privacy', platformPrivacySchema),
      );
    },

    /** Para Seguridad y Operación: bloqueos por intentos, errores de la API, pulso del cron. */
    record(kind: PlatformEventKind, input?: PlatformEventInput) {
      return recordPlatformEvent(db, logger, kind, input);
    },

    /** Borra los eventos de más de 90 días (tarea programada). */
    async purgeEvents(): Promise<number> {
      const { rows } = await sql<{ n: number }>`select platform.purge_events() as n`.execute(db);
      return rows[0]?.n ?? 0;
    },
  };
}
