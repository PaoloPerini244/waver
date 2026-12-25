import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../worker/index.ts';

const assets = { fetch: vi.fn(async () => new Response('index')) };
const env: Env = { API_ORIGIN: 'https://api.example', PROXY_SECRET: 's3creto', ASSETS: assets };
const cache = { match: vi.fn(), put: vi.fn(async () => undefined) };
const upstream = vi.fn();

function ctx() {
  return { waitUntil: vi.fn() };
}

beforeEach(() => {
  cache.match.mockResolvedValue(undefined);
  vi.stubGlobal('caches', { default: cache });
  vi.stubGlobal('fetch', upstream);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Worker del front', () => {
  it('lo que no es /api lo sirven los archivos estáticos', async () => {
    const res = await worker.fetch(
      new Request('https://waver.paoloperini.dev/peluqueria-demo'),
      env,
      ctx(),
    );
    expect(await res.text()).toBe('index');
    expect(upstream).not.toHaveBeenCalled();
    // /apiario no es la API.
    await worker.fetch(new Request('https://waver.paoloperini.dev/apiario'), env, ctx());
    expect(upstream).not.toHaveBeenCalled();
  });

  it('manda /api a la API con el secreto y la IP real, sin las cabeceras que pueda inventar el cliente', async () => {
    upstream.mockResolvedValue(new Response('{}'));
    const request = new Request('https://waver.paoloperini.dev/api/v1/me?x=1', {
      method: 'POST',
      body: '{"a":1}',
      headers: {
        'CF-Connecting-IP': '203.0.113.7',
        'X-Proxy-Secret': 'falso',
        'X-Client-IP': '1.2.3.4',
        'X-Forwarded-For': '1.2.3.4',
        Cookie: '__Host-sid=abc',
      },
    });
    await worker.fetch(request, env, ctx());

    const [target, init] = upstream.mock.calls[0] as [URL, RequestInit];
    expect(target.toString()).toBe('https://api.example/api/v1/me?x=1');
    const headers = init.headers as Headers;
    expect(headers.get('X-Proxy-Secret')).toBe('s3creto');
    expect(headers.get('X-Client-IP')).toBe('203.0.113.7');
    expect(headers.has('X-Forwarded-For')).toBe(false);
    expect(headers.get('Cookie')).toBe('__Host-sid=abc');
    expect(init.redirect).toBe('manual');
    expect(init.body).not.toBeUndefined();
    expect(cache.match).not.toHaveBeenCalled();
  });

  it('sin CF-Connecting-IP no manda X-Client-IP', async () => {
    upstream.mockResolvedValue(new Response('{}'));
    await worker.fetch(
      new Request('https://waver.paoloperini.dev/api/v1/x', {
        headers: { 'X-Client-IP': '1.2.3.4' },
      }),
      env,
      ctx(),
    );
    const headers = (upstream.mock.calls[0] as [URL, RequestInit])[1].headers as Headers;
    expect(headers.has('X-Client-IP')).toBe(false);
  });

  it('guarda en la caché del borde solo el GET público sin Set-Cookie', async () => {
    const cases: [string, ResponseInit, boolean][] = [
      ['GET', { headers: { 'Cache-Control': 'public, max-age=60' } }, true],
      ['GET', { headers: { 'Cache-Control': 'private, no-store' } }, false],
      ['GET', { headers: { 'Cache-Control': 'public', 'Set-Cookie': 'a=b' } }, false],
      ['GET', { status: 404, headers: { 'Cache-Control': 'public' } }, false],
      ['POST', { headers: { 'Cache-Control': 'public' } }, false],
    ];
    for (const [method, init, cached] of cases) {
      upstream.mockResolvedValueOnce(new Response('{}', init));
      const c = ctx();
      await worker.fetch(
        new Request('https://waver.paoloperini.dev/api/v1/public/businesses/demo', {
          method,
          body: method === 'POST' ? '' : undefined,
        }),
        env,
        c,
      );
      expect(c.waitUntil).toHaveBeenCalledTimes(cached ? 1 : 0);
    }
  });

  it('devuelve lo que ya está en la caché sin ir a la API', async () => {
    const hit = new Response('cache');
    cache.match.mockResolvedValue(hit);
    const res = await worker.fetch(
      new Request('https://waver.paoloperini.dev/api/v1/public/x'),
      env,
      ctx(),
    );
    expect(res).toBe(hit);
    expect(upstream).not.toHaveBeenCalled();
  });
});
