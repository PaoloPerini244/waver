// Caja negra del bot (copiada de Fasttrack, adaptada a turnos): le manda las conversaciones de
// `eval-cases.ts` y por cada respuesta mide el tiempo total y por paso (historial, cada vuelta de la
// IA y herramientas) y comprueba la calidad (herramientas, texto, botones y qué pasó con el turno en
// el panel «Lo que ve el negocio»).
//
//   pnpm --filter @waver/api bot:eval [--target local|remote] [--url https://…] [--model gemini-…]
//                                     [--only texto] [--gap ms] [--compare [informe.json]]
//
// local: el chat de `/probar` en el proceso, con la IA real (GEMINI_API_KEY) y un Postgres local o
//        el del CI (MIGRATION_DATABASE_URL y DATABASE_URL_DIRECT), nunca Neon: migra y siembra la demo.
// remote: HTTP a `/api/v1/demo/chat` de la demo publicada, de punta a punta (Worker, Render, base e
//        IA). Exige DEMO_CODE: un código de invitación del bot vigente (`pnpm demo:invite`) con
//        mensajes de sobra. Las reservas usan mails de prueba de Resend (`delivered+…@resend.dev`).
// Deja el informe en `eval-results/` y, con --compare, lo compara con el anterior del mismo destino.
// Sale con error si falla un caso o si el p95 pasa los 5 s.
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  DEMO_CODE_HEADER,
  type DemoBusinessView,
  type DemoChatRequest,
  type DemoChatResponse,
} from '@waver/shared';
import { pino } from 'pino';
import { createDatabase } from '../db/database.ts';
import { migrateToLatest } from '../db/migrator.ts';
import type { LlmClient } from '../modules/bot/llm.ts';
import { createDemoBotData } from '../modules/bot/demo-data.ts';
import {
  EVAL_CASES,
  evalDays,
  evalMinutes,
  fill,
  type ChatAction,
  type EvalCase,
} from '../modules/bot/eval-cases.ts';
import {
  compareRuns,
  retryDelayMs,
  stepTimes,
  summarize,
  type CaseReport,
  type Dist,
  type RunReport,
  type TurnReport,
} from '../modules/bot/eval-report.ts';
import { createGeminiLlm, GeminiError } from '../modules/bot/gemini-llm.ts';
import { createBookingsService } from '../modules/bookings/service.ts';
import { createBusinessesService } from '../modules/businesses/service.ts';
import { createCatalogService } from '../modules/catalog/service.ts';
import { createDemoChat, LLM_DOWN_REPLY } from '../modules/demo/chat.ts';
import { generateDemoCode, hashDemoCode } from '../modules/demo/invites.ts';
import { createMemoryMailSender } from '../modules/notifications/mail.ts';
import { createJobQueue } from '../modules/notifications/queue.ts';
import { seedDemo } from './seed-demo.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const target = arg('target') === 'remote' ? 'remote' : 'local';
if (target === 'remote' && !process.env.DEMO_CODE) {
  throw new Error('Falta DEMO_CODE: la demo publicada pide un código de invitación (demo:invite)');
}
const url = (arg('url') ?? 'https://waver.paoloperini.dev').replace(/\/$/, '');
const only = arg('only');
const compareArg = process.argv.includes('--compare') ? (arg('compare') ?? '') : undefined;
// En remoto, el tope por IP del chat es 10 mensajes por minuto y la cuota gratis de Gemini, 15
// pedidos por minuto (hasta 3 por mensaje): 12 s entre mensajes no choca con ninguno.
// El nivel gratis de Gemini da 15 pedidos por minuto y cada mensaje usa 1 a 3: pausa entre mensajes.
const gapMs = Number(arg('gap') ?? (target === 'remote' ? 12_000 : 8_000));
const P95_TARGET_MS = 5000;
const RESULTS_DIR = new URL('../../eval-results/', import.meta.url);
const TZ = 'America/Argentina/Buenos_Aires';
const run = Date.now().toString(36);

type Reply = { body: string; buttons: { id: string; title: string }[] };
interface Sent {
  reply: Reply;
  turn: Omit<TurnReport, 'input'>;
  tools: string[];
}
interface Session {
  send(req: Omit<DemoChatRequest, 'sessionId' | 'trace'>): Promise<Sent>;
  view(): Promise<DemoBusinessView>;
}
interface Target {
  model: string;
  session(): Session;
  close(): Promise<void>;
}

function toSent(data: DemoChatResponse, ms: number, waitedMs = 0, waits: number[] = []): Sent {
  let call = 0;
  const steps = stepTimes(data.trace ?? []).map((s) =>
    s.step.startsWith('llm_') ? { ...s, ms: s.ms - (waits[call++] ?? 0) } : s,
  );
  const serverMs = data.usage?.ms ?? data.trace?.at(-1)?.ms;
  return {
    reply: {
      body: data.reply.body,
      buttons: data.reply.kind === 'buttons' ? data.reply.buttons : [],
    },
    tools: steps.filter((s) => s.step.startsWith('tool:')).map((s) => s.step.slice(5)),
    turn: {
      ms,
      ...(target === 'remote' && serverMs !== undefined ? { serverMs } : {}),
      steps,
      rounds: data.usage?.rounds,
      inputTokens: data.usage?.inputTokens,
      outputTokens: data.usage?.outputTokens,
      costUsd: data.usage?.costUsd,
      ...(waitedMs ? { waitedMs } : {}),
    },
  };
}

// Local: el chat de `/probar` con la IA real. La cuota gratis (15 pedidos por minuto) se respeta
// antes de cada llamada y los 429 se reintentan; esa espera se descuenta del tiempo medido.
async function localTarget(): Promise<Target> {
  const ownerUrl = process.env.MIGRATION_DATABASE_URL;
  const appUrl = process.env.DATABASE_URL_DIRECT;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.log('Sin GEMINI_API_KEY: la caja negra local no corre.');
    process.exit(0);
  }
  if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
    throw new Error(
      'MIGRATION_DATABASE_URL y DATABASE_URL_DIRECT deben apuntar a un Postgres local',
    );
  }
  const model = arg('model') ?? process.env.BOT_MODEL ?? 'gemini-3.5-flash-lite';
  // Solo los errores: si la reserva por botón falla, el motivo queda en el log de la corrida.
  const logger = pino({ level: 'error' });
  const owner = createDatabase(ownerUrl, { max: 1 });
  const db = createDatabase(appUrl, { max: 4 });
  const { error } = await migrateToLatest(owner);
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  await seedDemo(owner);
  const { id: inviteId } = await owner
    .insertInto('demo_invites')
    .values({
      code_hash: hashDemoCode(generateDemoCode()),
      kind: 'bot',
      label: `bot:eval ${run}`,
      expires_at: new Date(Date.now() + 86_400_000),
      max_uses: 1000,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const queue = await createJobQueue(appUrl, logger);
  const mailSender = createMemoryMailSender();
  const common = {
    db,
    queue,
    mailSender,
    logger,
    appUrl: 'http://localhost:5180',
    tokenSecret: 'e'.repeat(32),
  };
  const bookings = createBookingsService(common);
  const businesses = createBusinessesService({ ...common, storage: undefined });
  // Como en server.ts: sin la cola, la reserva por botón falla («Queue bookings.notify does not exist»).
  for (const [name, handler] of Object.entries(bookings.jobHandlers)) {
    await queue.register(name, handler);
  }
  const catalog = createCatalogService({ db });

  const gemini = createGeminiLlm(apiKey);
  const calls: number[] = [];
  let waits: number[] = [];
  const llm: LlmClient = {
    async create(params) {
      let waited = 0;
      let limited = 0;
      let overloaded = 0;
      for (;;) {
        const recent = calls.filter((t) => t > Date.now() - 60_000);
        if (recent.length >= 15) {
          const ms = (recent[0] ?? 0) + 60_000 - Date.now() + 50;
          await sleep(ms);
          waited += ms;
        }
        calls.push(Date.now());
        try {
          const response = await gemini.create(params);
          waits.push(waited);
          return response;
        } catch (error) {
          if (!(error instanceof GeminiError)) throw error;
          // 503 «high demand»: la saturación es de Google, no del bot; se espera y se reintenta.
          if (error.status === 503 && ++overloaded <= 4) {
            console.log('  503 de la IA (saturada): espero 20 s');
            await sleep(20_000);
            waited += 20_000;
            continue;
          }
          if (error.status !== 429) throw error;
          if (++limited > 4) {
            throw new Error(`429 repetido de la IA: ${error.message.slice(0, 300)}`, {
              cause: error,
            });
          }
          const ms = retryDelayMs(error.message);
          console.log(`  429 de la IA: espero ${Math.round(ms / 1000)} s`);
          await sleep(ms);
          waited += ms;
        }
      }
    },
  };
  const chat = createDemoChat({
    db,
    llm,
    model,
    data: createDemoBotData({ businesses, catalog, bookings }),
    budgetUsd: 1000,
    maxPerSession: 50,
    logger,
  });

  return {
    model,
    session() {
      const sessionId = randomUUID();
      return {
        async send(req) {
          waits = [];
          const started = Date.now();
          const data = await chat.send({ sessionId, ...req, trace: true }, inviteId);
          const waited = waits.reduce((a, b) => a + b, 0);
          return toSent(data, Date.now() - started - waited, waited, waits);
        },
        view: () => chat.businessView(sessionId),
      };
    },
    close: async () => {
      await queue.stop();
      await Promise.all([owner.destroy(), db.destroy()]);
    },
  };
}

// Remoto: la demo publicada de punta a punta. Si la IA no responde o el tope por IP corta, espera
// un minuto y repite el mensaje; esa espera no se mide.
function remoteTarget(): Target {
  let model = 'remoto';
  const headers = {
    'content-type': 'application/json',
    [DEMO_CODE_HEADER]: process.env.DEMO_CODE ?? '',
  };
  return {
    get model() {
      return model;
    },
    session() {
      const sessionId = randomUUID();
      return {
        async send(req) {
          const body = JSON.stringify({ sessionId, ...req, trace: true });
          for (let attempt = 0; ; attempt += 1) {
            const started = Date.now();
            const res = await fetch(`${url}/api/v1/demo/chat`, {
              method: 'POST',
              headers,
              body,
              signal: AbortSignal.timeout(60_000),
            });
            const ms = Date.now() - started;
            const retryable = res.status === 429 || res.status >= 500;
            const data = res.ok ? ((await res.json()) as DemoChatResponse) : undefined;
            if ((retryable || data?.reply.body === LLM_DOWN_REPLY) && attempt < 2) {
              console.log(`  la demo no respondió (${res.status}): espero 60 s y repito`);
              await sleep(60_000);
              continue;
            }
            if (!data) throw new Error(`La demo respondió ${res.status}: ${await res.text()}`);
            if (data.usage) model = data.usage.model;
            return toSent(data, ms);
          }
        },
        async view() {
          const res = await fetch(`${url}/api/v1/demo/business-view?sessionId=${sessionId}`, {
            headers,
            signal: AbortSignal.timeout(30_000),
          });
          if (!res.ok) throw new Error(`El panel respondió ${res.status}`);
          return (await res.json()) as DemoBusinessView;
        },
      };
    },
    close: () => Promise.resolve(),
  };
}

/** Lo último que pasó con los turnos de la conversación (null: ninguno). */
async function lastAction(session: Session): Promise<ChatAction | null> {
  const { bookings } = await session.view();
  return bookings.find((b) => b.chatLatest)?.chatAction ?? null;
}

const dayText = (d: Date) =>
  `el ${new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: TZ }).format(d)}`;
const seed = Number.parseInt(run.slice(-4), 36);
const [day1, day2] = evalDays(new Date(), seed);
const vars = (i: number) => ({
  dia: dayText(day1),
  dia2: dayText(day2),
  min: evalMinutes(seed),
  mail: `delivered+eval-${run}-${i}@resend.dev`,
});

async function runCase(t: Target, c: EvalCase, i: number, first: boolean): Promise<CaseReport> {
  const session = t.session();
  const tools: string[] = [];
  const turns: TurnReport[] = [];
  let last: Reply = { body: '', buttons: [] };
  const report = (fails: string[]): CaseReport => ({
    name: c.name,
    ok: fails.length === 0,
    fails,
    skipped: [],
    tools,
    turns,
    lastReply: last.body,
  });

  for (const [n, turn] of c.turns.entries()) {
    if (gapMs && !(first && n === 0)) await sleep(gapMs);
    let req: Omit<DemoChatRequest, 'sessionId' | 'trace'>;
    let input: string;
    if ('say' in turn) {
      input = fill(turn.say, vars(i));
      req = { text: input };
    } else {
      const choice = last.buttons.find(
        (b) => b.id === turn.press || b.id.startsWith(`${turn.press}:`),
      )?.id;
      if (!choice) return report([`no hubo botón ${turn.press}`]);
      input = `[${turn.press}]`;
      req = { choice };
    }
    const sent = await session.send(req);
    turns.push({ input, ...sent.turn });
    tools.push(...sent.tools);
    last = sent.reply;
  }

  const e = c.expect;
  const fails: string[] = [];
  // «a|b»: alcanza con cualquiera de las dos.
  for (const name of e.tools ?? [])
    if (!name.split('|').some((n) => tools.includes(n))) fails.push(`no usó ${name}`);
  if (e.match && !e.match.test(last.body)) fails.push(`no coincide ${e.match}`);
  if (e.notMatch?.test(last.body)) fails.push(`coincide ${e.notMatch}`);
  if (e.buttons !== undefined && e.buttons !== last.buttons.length > 0)
    fails.push(`botones ≠ ${e.buttons}`);
  if (e.action !== undefined) {
    const action = await lastAction(session);
    if (action !== e.action) fails.push(`turno ${action ?? 'ninguno'} ≠ ${e.action ?? 'ninguno'}`);
  }
  return report(fails);
}

const fmt = (d: Dist | undefined) => (d ? `p50 ${d.p50} · p95 ${d.p95} · máx ${d.max} ms` : '—');

function commit(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim() !== '';
    return dirty ? `${sha}-cambios` : sha;
  } catch {
    return process.env.GITHUB_SHA?.slice(0, 7) ?? 'sin-git';
  }
}

function previousReport(file: string): RunReport | undefined {
  if (compareArg) return JSON.parse(readFileSync(compareArg, 'utf8')) as RunReport;
  const name = readdirSync(RESULTS_DIR)
    .filter((n) => n.endsWith(`-${target}.json`) && n !== file)
    .sort()
    .at(-1);
  return name
    ? (JSON.parse(readFileSync(new URL(name, RESULTS_DIR), 'utf8')) as RunReport)
    : undefined;
}

const t = target === 'remote' ? remoteTarget() : await localTarget();
try {
  const cases = EVAL_CASES.filter((c) => !only || c.name.includes(only));
  const reports: CaseReport[] = [];
  console.log(
    `Caja negra · ${target}${target === 'remote' ? ` (${url})` : ''} · ${cases.length} casos`,
  );
  for (const [i, c] of cases.entries()) {
    const r = await runCase(t, c, i, i === 0);
    reports.push(r);
    const worst = Math.max(0, ...r.turns.map((tr) => tr.ms));
    console.log(
      `${r.ok ? '✓' : '✗'} ${c.name} · ${worst} ms${r.ok ? '' : ` — ${r.fails.join('; ')}\n    respuesta: ${r.lastReply.replace(/\n/g, ' ⏎ ')}`}`,
    );
  }

  const summary = summarize(reports);
  const date = new Date().toISOString();
  const report: RunReport = {
    date,
    commit: commit(),
    model: t.model,
    target,
    ...(target === 'remote' ? { url } : {}),
    summary,
    cases: reports,
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = `${date.replace(/[:.]/g, '-')}-${target}.json`;
  writeFileSync(new URL(file, RESULTS_DIR), `${JSON.stringify(report, null, 2)}\n`);

  const s = summary;
  console.log(
    [
      '',
      `Modelo ${t.model} · ${s.passed}/${s.cases} casos · commit ${report.commit}`,
      `Respuestas (${s.responses.n}): ${fmt(s.responses)} (objetivo p95 ≤ ${P95_TARGET_MS})`,
      ...(s.server ? [`  dentro del bot: ${fmt(s.server)}`] : []),
      `  historial: ${fmt(s.history)}`,
      `  vuelta de la IA: ${fmt(s.llmRound)} · vueltas por respuesta ${s.rounds ? `${s.rounds.avg.toFixed(2)} (máx ${s.rounds.max})` : '—'}`,
      `  herramientas y base por respuesta: ${fmt(s.tools)}`,
      `  horarios libres: ${fmt(s.slots)}`,
      `Tokens ${s.tokens ? `${s.tokens.input} entrada · ${s.tokens.output} salida` : '—'} · costo USD ${s.costUsd?.toFixed(4) ?? '—'}`,
      'Pasos más lentos:',
      ...s.slowest.map((x) => `  ${x.ms} ms ${x.step} — ${x.case} («${x.input}»)`),
      `Informe: eval-results/${file}`,
    ].join('\n'),
  );
  if (compareArg !== undefined) {
    const prev = previousReport(file);
    console.log(
      prev ? compareRuns(prev, report).join('\n') : 'Sin corrida anterior para comparar.',
    );
  }
  process.exitCode = s.passed < s.cases || s.responses.p95 > P95_TARGET_MS ? 1 : 0;
} finally {
  await t.close();
}
