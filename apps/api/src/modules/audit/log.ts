import type { Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';

export interface AuditEntryInput {
  businessId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  data?: object;
}

/**
 * Agrega una fila a `audit_log` (solo se agrega, nunca se edita) dentro de la transacción de la
 * acción, así queda registrada solo si la acción se guarda (ver 🔐 Seguridad › Auditoría).
 */
export function recordAudit(trx: Kysely<Database>, entry: AuditEntryInput) {
  return trx
    .insertInto('audit_log')
    .values({
      business_id: entry.businessId,
      actor_user_id: entry.actorUserId,
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      data: JSON.stringify(entry.data ?? {}),
    })
    .execute();
}

/** Campos que cambiaron entre dos objetos, con su valor anterior y el nuevo. */
export function changedFields<T extends object>(
  before: T,
  after: T,
  keys: readonly (keyof T)[],
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of keys) {
    if (before[key] !== after[key]) {
      changes[String(key)] = { from: before[key] ?? null, to: after[key] ?? null };
    }
  }
  return changes;
}
