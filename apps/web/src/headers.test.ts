import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('CSP de la web', () => {
  const csp = /Content-Security-Policy: (.+)/.exec(read('../public/_headers'))?.[1] ?? '';

  it('no tiene comodines de host', () => {
    expect(csp).not.toBe('');
    expect(csp).not.toMatch(/https:\/\/\*/);
  });

  it('deja cargar las imágenes solo del bucket público de producción', () => {
    const base = /S3_PUBLIC_BASE_URL\s+value: (\S+)/.exec(read('../../../render.yaml'))?.[1];
    expect(base).toBeDefined();
    const host = new URL(base ?? '').origin;
    const imgSrc = csp.split(';').find((d) => d.trim().startsWith('img-src')) ?? '';
    expect(imgSrc.trim().split(/\s+/)).toContain(host);
  });
});
