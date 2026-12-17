import type {
  LlmClient,
  LlmMessage,
  LlmResponse,
  LlmStopReason,
  LlmTextBlock,
  LlmToolResultBlock,
  LlmToolUseBlock,
} from './llm.ts';

// LLM falso y determinista para los tests, el CI y el E2E del chat (sin clave de la IA): pide
// los servicios, busca horarios del primero para los 7 días desde hoy y los resume por día.
// Rechaza lo que no es de turnos. Nunca corre en producción (lo frena la config).

const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 };

/** La línea «[Hoy: …]» que agrega el sistema al mensaje del cliente. */
const SYSTEM_LINE = /^\[Hoy:[^\]]*\]\n/;
const OFF_TOPIC = /receta|clima|chiste|c[oó]digo|programa|noticia|f[uú]tbol/i;
export const FAKE_OFF_TOPIC_REPLY = 'Solo puedo ayudarte con los turnos de acá. ¿Buscamos uno?';

function message(content: (LlmTextBlock | LlmToolUseBlock)[], stop: LlmStopReason): LlmResponse {
  return { model: 'fake', content, stop_reason: stop, usage };
}

const text = (body: string) => message([{ type: 'text', text: body }], 'end_turn');
const toolUse = (name: string, input: Record<string, unknown>) =>
  message([{ type: 'tool_use', id: `tu_${name}`, name, input }], 'tool_use');

function lastResult(messages: LlmMessage[]): Record<string, unknown> | null {
  const last = messages.at(-1);
  if (!last || typeof last.content === 'string') return null;
  const block = last.content.find((b): b is LlmToolResultBlock => b.type === 'tool_result');
  return block ? (JSON.parse(block.content) as Record<string, unknown>) : null;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

interface Day {
  dia: string;
  horarios: string[];
}

function summarize(result: Record<string, unknown> | null): string {
  const days = (result?.dias ?? []) as Day[];
  if (!days.length) return 'No encontré horarios libres esos días. ¿Busco en otros?';
  const lines = days.map((d) => `- ${d.dia}: ${d.horarios.slice(0, 4).join(', ')}`);
  return [`Horarios libres de ${String(result?.servicio)}:`, ...lines].join('\n');
}

export function createFakeLlm(): LlmClient {
  return {
    create(params) {
      const { messages } = params;
      const result = lastResult(messages);
      if (params.tool_choice?.type === 'none' || result?.dias) {
        return Promise.resolve(text(summarize(result)));
      }
      if (result?.servicios) {
        const first = messages.find((m) => m.role === 'user' && typeof m.content === 'string');
        const firstText = typeof first?.content === 'string' ? first.content : '';
        const said = messages.findLast((m) => typeof m.content === 'string' && m.role === 'user');
        const today =
          /\((\d{4}-\d{2}-\d{2})\)/.exec(String(said?.content ?? firstText))?.[1] ??
          new Date().toISOString().slice(0, 10);
        return Promise.resolve(
          toolUse('horarios_libres', {
            servicio: 1,
            profesional: 0,
            desde: today,
            hasta: addDays(today, 6),
          }),
        );
      }
      const last = messages.at(-1);
      const asked = typeof last?.content === 'string' ? last.content.replace(SYSTEM_LINE, '') : '';
      if (OFF_TOPIC.test(asked)) return Promise.resolve(text(FAKE_OFF_TOPIC_REPLY));
      return Promise.resolve(toolUse('servicios', {}));
    },
  };
}
