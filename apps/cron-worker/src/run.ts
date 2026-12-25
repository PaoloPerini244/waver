/** Lo que el Worker necesita del entorno (variables, secretos y el KV de estado). */
export interface Env {
  API_URL: string;
  CRON_SECRET: string;
  /** Opcional: a dónde avisar tras 2 fallas seguidas (compatible con ntfy.sh). */
  ALERT_WEBHOOK_URL?: string;
  /** Opcional: con ntfy, reenvía el aviso a este mail (cabecera `Email`). */
  ALERT_EMAIL?: string;
  STATE: Pick<KVNamespace, 'get' | 'put'>;
}

/**
 * Una vez por hora: Render gratis duerme a los 15 min sin pedidos y Neon a los 5 min sin consultas,
 * y los dos tienen horas gratis por mes que no alcanzan para tenerlos despiertos todo el día (D59).
 */
export const TASKS_CRON = '0 * * * *';

/** Render tarda hasta ~1 minuto en despertar: más que eso es una falla. */
const TIMEOUT_MS = 90_000;
const FAILURES_KEY = 'consecutive-failures';
const ALERT_AFTER = 2;

export interface CheckResult {
  check: string;
  ok: boolean;
  status: number | null;
  ms: number;
  body?: unknown;
}

type Fetch = typeof fetch;

async function call(fetchFn: Fetch, check: string, url: string, init: RequestInit = {}) {
  const started = Date.now();
  try {
    const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body: unknown = await res.json().catch(() => null);
    return { check, ok: res.ok, status: res.status, ms: Date.now() - started, body };
  } catch {
    return { check, ok: false, status: null, ms: Date.now() - started };
  }
}

/**
 * Una corrida del cron: primero `/health/ready` (despierta a Render y a la base) y, si la API y la
 * base responden, `POST /internal/cron`. Registra cada llamada (si respondió y cuánto tardó) y
 * avisa una vez al llegar a 2 fallas seguidas.
 */
export async function runCron(env: Env, fetchFn: Fetch = fetch) {
  const api = `${env.API_URL.replace(/\/$/, '')}/api/v1`;
  const results: CheckResult[] = [];
  const ready = await call(fetchFn, 'ready', `${api}/health/ready`);
  results.push(ready);
  if (ready.ok) {
    results.push(
      await call(fetchFn, 'cron', `${api}/internal/cron`, {
        method: 'POST',
        headers: { 'X-Cron-Secret': env.CRON_SECRET },
      }),
    );
  }
  for (const result of results) console.log(JSON.stringify(result));

  const failed = results.find((r) => !r.ok);
  const previous = Number((await env.STATE.get(FAILURES_KEY)) ?? '0');
  if (!failed) {
    // Solo se escribe si cambia: el KV gratis tiene un tope de escrituras por día.
    if (previous > 0) await env.STATE.put(FAILURES_KEY, '0');
    return { results, failures: 0, alerted: false };
  }
  const failures = previous + 1;
  await env.STATE.put(FAILURES_KEY, String(failures));
  const alerted = failures === ALERT_AFTER && (await alert(fetchFn, env, failed));
  return { results, failures, alerted };
}

async function alert(fetchFn: Fetch, env: Env, failed: CheckResult): Promise<boolean> {
  if (!env.ALERT_WEBHOOK_URL) {
    console.error('Waver: 2 fallas seguidas y sin ALERT_WEBHOOK_URL para avisar');
    return false;
  }
  const what = failed.status === null ? 'no respondió' : `respondió ${failed.status}`;
  try {
    const res = await fetchFn(env.ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        Title: 'Waver: la API falla',
        ...(env.ALERT_EMAIL ? { Email: env.ALERT_EMAIL } : {}),
      },
      body: `Dos fallas seguidas del cron. Última: ${failed.check} ${what} (${failed.ms} ms) en ${env.API_URL}.`,
    });
    return res.ok;
  } catch {
    return false;
  }
}
