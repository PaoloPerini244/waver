import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.ts';

export interface Tenant {
  businessId: string;
  userId: string;
}

/**
 * Transacción dentro de un negocio: fija `app.business_id` y `app.user_id` (solo para esta
 * transacción, compatible con el pooler de Neon) y pasa al rol `turnok_app`, al que se le
 * aplican las políticas de RLS (ver 🗄️ Base de datos › Aislamiento entre negocios).
 * El `businessId` sale siempre de la membresía verificada en el servidor.
 */
export function withTenant<T>(
  db: Kysely<Database>,
  { businessId, userId }: Tenant,
  fn: (trx: Kysely<Database>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`select set_config('app.business_id', ${businessId}, true), set_config('app.user_id', ${userId}, true)`.execute(
      trx,
    );
    await sql`set local role turnok_app`.execute(trx);
    return fn(trx);
  });
}

/**
 * Vuelve al rol de la API dentro de la transacción del negocio, para lo que no es del negocio
 * (encolar un trabajo de pg-boss en la misma transacción). Después no se consulta nada del negocio.
 */
export async function leaveTenantRole(trx: Kysely<Database>): Promise<void> {
  await sql`reset role`.execute(trx);
}
