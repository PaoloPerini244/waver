import type { Kysely } from 'kysely';
import type { Database, ProductEventName } from '../../db/schema.ts';

/**
 * Registra un evento de producto dentro de la transacción del cambio (si se deshace, el evento
 * tampoco existe). `data` nunca lleva datos personales: solo ids y valores de negocio.
 */
export async function trackEvent(
  trx: Kysely<Database>,
  businessId: string,
  name: ProductEventName,
  data: Record<string, string | number | boolean> = {},
): Promise<void> {
  await trx
    .insertInto('product_events')
    .values({ business_id: businessId, name, data: JSON.stringify(data) })
    .execute();
}
