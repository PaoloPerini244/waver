import { describe, expect, it, vi } from 'vitest';
import { runCron, TASKS_CRON, type Env } from './run.ts';

function memoryKv() {
  const data = new Map<string, string>();
  return {
    data,
    get: (key: string) => Promise.resolve(data.get(key) ?? null),
    put: (key: string, value: string) => {
      data.set(key, value);
      return Promise.resolve();
    },
  } as unknown as Env['STATE'] & { data: Map<string, string> };
}

const env = (state = memoryKv()): Env & { STATE: ReturnType<typeof memoryKv> } => ({
  API_URL: 'https://api.example.com/',
  CRON_SECRET: 's'.repeat(32),
  ALERT_WEBHOOK_URL: 'https://ntfy.example/turnok',
  ALERT_EMAIL: 'equipo@example.com',
  STATE: state,
});

/** `fetch` falso: responde según la ruta. */
function fakeFetch(routes: Record<string, number | 'timeout'>) {
  return vi.fn<typeof fetch>((input) => {
    const url = String(input);
    const path = Object.keys(routes).find((p) => url.endsWith(p));
    const status = path ? routes[path] : 404;
    if (status === 'timeout') return Promise.reject(new Error('timeout'));
    return Promise.resolve(Response.json({ ok: true }, { status: status ?? 404 }));
  });
}

vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

describe('Worker de cron', () => {
  it('corre una vez por hora (el mismo valor que crons en wrangler.jsonc)', () => {
    expect(TASKS_CRON).toBe('0 * * * *');
  });

  it('chequea /health/ready y llama al cron con el secreto', async () => {
    const fetchFn = fakeFetch({ '/health/ready': 200, '/internal/cron': 200 });
    const { results, failures } = await runCron(env(), fetchFn);
    expect(results.map((r) => [r.check, r.ok])).toEqual([
      ['ready', true],
      ['cron', true],
    ]);
    expect(failures).toBe(0);
    const init = fetchFn.mock.calls[1]?.[1];
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'X-Cron-Secret': 's'.repeat(32) });
  });

  it('si la base no está lista no llama al cron', async () => {
    const fetchFn = fakeFetch({ '/health/ready': 503 });
    const { results } = await runCron(env(), fetchFn);
    expect(results.map((r) => r.check)).toEqual(['ready']);
  });

  it('avisa una sola vez al llegar a 2 fallas seguidas y se reinicia al andar', async () => {
    const e = env();
    const failing = fakeFetch({ '/health/ready': 200, '/internal/cron': 500, '/turnok': 200 });
    expect((await runCron(e, failing)).alerted).toBe(false);
    const second = await runCron(e, failing);
    expect(second).toMatchObject({ failures: 2, alerted: true });
    const alertCall = failing.mock.calls.find(([url]) => String(url).endsWith('/turnok'));
    expect(alertCall?.[1]?.headers).toMatchObject({ Email: 'equipo@example.com' });
    expect(String(alertCall?.[1]?.body)).toContain('cron respondió 500');
    expect((await runCron(e, failing)).alerted).toBe(false);

    await runCron(e, fakeFetch({ '/health/ready': 200, '/internal/cron': 200 }));
    expect(e.STATE.data.get('consecutive-failures')).toBe('0');
  });

  it('cuenta como falla que la API no responda', async () => {
    const { results, failures } = await runCron(env(), fakeFetch({ '/health/ready': 'timeout' }));
    expect(results[0]).toMatchObject({ ok: false, status: null });
    expect(failures).toBe(1);
  });
});
