import {
  demoSlug,
  type DemoBusinessView,
  type DemoChatRequest,
  type DemoChatResponse,
} from '@waver/shared';
import { sql, type Kysely, type Updateable } from 'kysely';
import type { Logger } from 'pino';
import type { BotProposalsTable, Database } from '../../db/schema.ts';
import {
  respond,
  type BotCustomer,
  type BotData,
  type BotReply,
  type BotSession,
  type LlmClient,
} from '../bot/bot.ts';
import { BUDGET_REPLY, overBudget, spentToday } from '../bot/budget.ts';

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
  /** Negocio del panel «Lo que ve el negocio» (el mismo de `data`). */
  slug?: string;
}

export const SESSION_CAP_REPLY =
  'Llegaste al máximo de mensajes de esta conversación. Recargá la página para empezar otra.';
export const LLM_DOWN_REPLY =
  'El bot no está disponible en este momento. Probá de nuevo en un rato.';

export type DemoChat = ReturnType<typeof createDemoChat>;

/** Lo que el botón «dijo» por el visitante (queda en el historial). */
const BUTTON_TEXT: Record<string, string> = {
  reservar: 'Sí, reservar',
  cancelar: 'Sí, cancelar',
  cambiar: 'Sí, cambiar',
  mantener: 'No, mantenerlo',
  no: 'No',
};

/** Estado de la conversación en la base: datos del cliente y turnos propuestos. */
export function botSession(db: Kysely<Database>, id: string): BotSession {
  const mark = async (n: number, values: Updateable<BotProposalsTable>) => {
    const acted = 'action' in values ? { acted_at: sql<Date>`clock_timestamp()` } : {};
    await db
      .updateTable('bot_proposals')
      .set({ ...values, ...acted })
      .where('session_id', '=', id)
      .where('n', '=', n)
      .execute();
  };
  return {
    id,
    async customer() {
      const row = await db
        .selectFrom('bot_sessions')
        .select('customer')
        .where('id', '=', id)
        .executeTakeFirst();
      return (row?.customer as BotCustomer | null | undefined) ?? null;
    },
    async saveCustomer(customer) {
      await db
        .updateTable('bot_sessions')
        .set({ customer: JSON.stringify(customer) })
        .where('id', '=', id)
        .execute();
    },
    async propose({ serviceId, resourceId, startsAt }) {
      // El número sale de la base: dos pedidos a la vez de la misma pestaña chocan en la clave.
      const row = await db
        .insertInto('bot_proposals')
        .columns(['session_id', 'n', 'service_id', 'resource_id', 'starts_at'])
        .expression((eb) =>
          eb
            .selectFrom('bot_proposals')
            .select([
              sql<string>`${id}::uuid`.as('session_id'),
              sql<number>`coalesce(max(n), 0) + 1`.as('n'),
              sql<string>`${serviceId}::uuid`.as('service_id'),
              sql<string>`${resourceId}::uuid`.as('resource_id'),
              sql<Date>`${new Date(startsAt)}::timestamptz`.as('starts_at'),
            ])
            .where('session_id', '=', id),
        )
        .returning('n')
        .executeTakeFirstOrThrow();
      return row.n;
    },
    async proposal(n) {
      const row = await db
        .selectFrom('bot_proposals')
        .select([
          'service_id',
          'resource_id',
          'starts_at',
          'booking_id',
          'change_starts_at',
          'change_resource_id',
        ])
        .where('session_id', '=', id)
        .where('n', '=', n)
        .executeTakeFirst();
      return row
        ? {
            serviceId: row.service_id,
            resourceId: row.resource_id,
            startsAt: row.starts_at.toISOString(),
            bookingId: row.booking_id,
            change:
              row.change_starts_at && row.change_resource_id
                ? {
                    startsAt: row.change_starts_at.toISOString(),
                    resourceId: row.change_resource_id,
                  }
                : null,
          }
        : null;
    },
    markBooked: (n, bookingId) => mark(n, { booking_id: bookingId, action: 'booked' }),
    async booked() {
      const rows = await db
        .selectFrom('bot_proposals')
        .select(['n', 'booking_id'])
        .where('session_id', '=', id)
        .where('booking_id', 'is not', null)
        .orderBy('n')
        .execute();
      return rows.map((r) => ({ n: r.n, bookingId: r.booking_id as string }));
    },
    proposeChange: (n, to) =>
      mark(n, { change_starts_at: new Date(to.startsAt), change_resource_id: to.resourceId }),
    markChanged: (n, to) =>
      mark(n, {
        starts_at: new Date(to.startsAt),
        resource_id: to.resourceId,
        change_starts_at: null,
        change_resource_id: null,
        action: 'rescheduled',
      }),
    markCancelled: (n) => mark(n, { action: 'cancelled' }),
  };
}

const VIEW_DAYS = 7;
const VIEW_LIMIT = 100;

/** «Ana P.»: nombre de pila e inicial del apellido. */
export function shortName(name: string): string {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  const initial = rest.at(-1)?.[0];
  return initial ? `${first} ${initial.toUpperCase()}.` : first;
}
export function createDemoChat(deps: DemoChatDeps) {
  const { db } = deps;
  const slug = deps.slug ?? demoSlug;
  return {
    /**
     * Panel «Lo que ve el negocio»: la agenda real de la demo de hoy a 7 días, sin datos
     * personales (nombre de pila e inicial), con los turnos de esta conversación marcados.
     */
    async businessView(sessionId: string): Promise<DemoBusinessView> {
      const now = deps.now?.() ?? new Date();
      const { timezone } = await deps.data.business();
      const rows = await db
        .selectFrom('bookings as b')
        .innerJoin('businesses as biz', 'biz.id', 'b.business_id')
        .innerJoin('resources as r', 'r.id', 'b.resource_id')
        .leftJoin('business_customers as c', 'c.id', 'b.business_customer_id')
        .leftJoin('bot_proposals as p', (j) =>
          j.onRef('p.booking_id', '=', 'b.id').on('p.session_id', '=', sessionId),
        )
        .select([
          'b.starts_at',
          'b.ends_at',
          'b.service_name',
          'b.status',
          'r.name as resource',
          'c.name as customer',
          'p.n',
          'p.action',
          sql<boolean>`p.acted_at is not null and p.acted_at = max(p.acted_at) over ()`.as(
            'latest',
          ),
        ])
        .where('biz.slug', '=', slug)
        .where(
          'b.starts_at',
          '>=',
          sql<Date>`(date_trunc('day', ${now}::timestamptz at time zone ${timezone}) at time zone ${timezone})`,
        )
        .where('b.starts_at', '<', new Date(now.getTime() + VIEW_DAYS * 86_400_000))
        .orderBy('b.starts_at')
        .limit(VIEW_LIMIT)
        .execute();
      return {
        timezone,
        bookings: rows.map((r) => ({
          startsAt: r.starts_at.toISOString(),
          endsAt: r.ends_at.toISOString(),
          service: r.service_name,
          resource: r.resource,
          customer: shortName(r.customer ?? 'Cliente'),
          status: r.status.toUpperCase() as Uppercase<typeof r.status>,
          chatTurn: r.n,
          chatAction: r.action ? (r.action.toUpperCase() as Uppercase<typeof r.action>) : null,
          chatLatest: r.latest === true,
        })),
      };
    },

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
      const spent = await overBudget(
        () => spentToday(db, timezone),
        deps.budgetUsd,
        req.choice !== undefined,
      );
      if (spent !== null) {
        deps.logger?.warn({ spent, limitUsd: deps.budgetUsd }, 'Tope diario de la IA');
        return { reply: { kind: 'text', body: BUDGET_REPLY }, remaining };
      }
      const inbound = await db
        .insertInto('bot_messages')
        .values({
          session_id: req.sessionId,
          direction: 'in',
          body: req.choice
            ? (BUTTON_TEXT[req.choice.split(':')[0] ?? ''] ?? 'No')
            : (req.text ?? ''),
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const result = await respond(
        {
          llm: deps.llm,
          model: deps.model,
          data: deps.data,
          session: botSession(db, req.sessionId),
          ...(deps.now && { now: deps.now }),
        },
        { history: previous, text: req.text ?? '', choice: req.choice },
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
      if (result && result.usage.rounds > 0) {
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
      if (!req.trace || !result) return { reply, remaining };
      const { usage } = result;
      return {
        reply,
        remaining,
        trace: result.trace,
        usage: {
          model: usage.model,
          rounds: usage.rounds,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: usage.costUsd,
          ms: usage.ms,
        },
      };
    },
  };
}
