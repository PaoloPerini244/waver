import type { DemoChatRequest, DemoChatResponse } from '@waver/shared';
import { sql, type Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../../db/schema.ts';
import { respond, type BotData, type BotReply, type LlmClient } from '../bot/bot.ts';
import { BUDGET_REPLY, spentToday } from '../bot/budget.ts';

// Chat de `/probar` (copiado del `demo-chat` de Fasttrack, adaptado): el bot desde la web, sin
// cuenta y solo con el negocio de la demo. Cada pestaña es una sesión (`sessionId` en
// sessionStorage) con sus mensajes, así el historial funciona entre mensajes.

export interface DemoChatDeps {
  db: Kysely<Database>;
  llm: LlmClient;
  model: string;
  /** Lo que el bot lee del negocio de la demo. */
  data: BotData;
  /** Tope diario de gasto en la IA (USD). */
  budgetUsd: number;
  /** Mensajes por sesión. */
  maxPerSession: number;
  logger?: Logger;
  now?: () => Date;
}

export const SESSION_CAP_REPLY =
  'Llegaste al máximo de mensajes de esta conversación. Recargá la página para empezar otra.';
export const LLM_DOWN_REPLY =
  'El bot no está disponible en este momento. Probá de nuevo en un rato.';

export type DemoChat = ReturnType<typeof createDemoChat>;

export function createDemoChat(deps: DemoChatDeps) {
  const { db } = deps;
  return {
    async send(req: DemoChatRequest, inviteId: string): Promise<DemoChatResponse> {
      await db
        .insertInto('bot_sessions')
        .values({ id: req.sessionId, invite_id: inviteId })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute();
      const previous = await db
        .selectFrom('bot_messages')
        .select(['direction', 'body'])
        .where('session_id', '=', req.sessionId)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      const count = previous.filter((m) => m.direction === 'in').length;
      if (count >= deps.maxPerSession) {
        return { reply: { kind: 'text', body: SESSION_CAP_REPLY }, remaining: 0 };
      }
      const remaining = deps.maxPerSession - count - 1;
      const { timezone } = await deps.data.business();
      const spent = await spentToday(db, timezone);
      if (spent >= deps.budgetUsd) {
        deps.logger?.warn({ spent, limitUsd: deps.budgetUsd }, 'Tope diario de la IA');
        return { reply: { kind: 'text', body: BUDGET_REPLY }, remaining };
      }
      const inbound = await db
        .insertInto('bot_messages')
        .values({ session_id: req.sessionId, direction: 'in', body: req.text })
        .returning('id')
        .executeTakeFirstOrThrow();

      const result = await respond(
        { llm: deps.llm, model: deps.model, data: deps.data, ...(deps.now && { now: deps.now }) },
        { history: previous, text: req.text },
      ).catch((error: unknown) => {
        // La IA caída o sin cuota: se contesta igual (y queda en el log), sin un 500 en la demo.
        deps.logger?.error({ err: error }, 'El bot del chat de /probar falló');
        return null;
      });
      const reply: BotReply = result?.reply ?? { kind: 'text', body: LLM_DOWN_REPLY };
      await db
        .insertInto('bot_messages')
        .values({
          session_id: req.sessionId,
          direction: 'out',
          body: reply.body,
          buttons: reply.kind === 'buttons' ? JSON.stringify(reply.buttons) : null,
          trace: result ? JSON.stringify(result.trace) : null,
          created_at: sql<Date>`now() + interval '1 millisecond'`,
        })
        .execute();
      if (result) {
        const { usage } = result;
        await db
          .insertInto('llm_usage')
          .values({
            session_id: req.sessionId,
            message_id: inbound.id,
            model: usage.model,
            rounds: usage.rounds,
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            cache_read_tokens: usage.cacheReadTokens,
            cost_usd: usage.costUsd.toFixed(6),
            ms: usage.ms,
          })
          .execute();
        deps.logger?.info(
          { tools: result.tools, rounds: usage.rounds, ms: usage.ms, costUsd: usage.costUsd },
          'bot',
        );
      }
      return { reply, remaining };
    },
  };
}
