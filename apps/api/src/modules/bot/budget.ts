import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';

// Copiado de Fasttrack: tope diario de gasto en la IA (`BOT_DAILY_BUDGET_USD`, por defecto 1).

export const BUDGET_REPLY =
  'El bot de la demo llegó a su tope de uso de hoy. Probá de nuevo mañana.';

/** Lo gastado hoy en la IA (día de la zona del negocio), en USD. */
export async function spentToday(db: Kysely<Database>, timeZone: string): Promise<number> {
  const row = await db
    .selectFrom('llm_usage')
    .select(sql<string>`coalesce(sum(cost_usd), 0)`.as('total'))
    .where(
      sql<boolean>`(created_at at time zone ${timeZone})::date = (now() at time zone ${timeZone})::date`,
    )
    .executeTakeFirstOrThrow();
  return Number(row.total);
}

/**
 * Lo gastado hoy si ya llegó al tope (`null` si queda margen). Los botones no llaman a la IA: no
 * cuentan ni consultan el gasto. Se corta antes de llamar a Gemini.
 */
export async function overBudget(
  spent: () => Promise<number>,
  limitUsd: number,
  isButton: boolean,
): Promise<number | null> {
  if (isButton) return null;
  const total = await spent();
  return total >= limitUsd ? total : null;
}
