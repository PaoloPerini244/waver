import { describe, expect, it } from 'vitest';
import { createMemoryLimitStore } from '../../http/rate-limit.ts';
import {
  DEMO_CODE_FAILS,
  createDemoInvites,
  generateDemoCode,
  hashDemoCode,
  inviteRejection,
  type DemoInviteRow,
} from './invites.ts';
import type { Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';

const now = new Date('2026-12-17T12:00:00Z');
const valid: DemoInviteRow = {
  id: '00000000-0000-4000-8000-000000000001',
  label: 'Empresa X',
  expires_at: new Date('2026-12-20T12:00:00Z'),
  max_uses: 3,
  used: 0,
  revoked_at: null,
};

describe('códigos de invitación', () => {
  it('genera códigos WV-XXXX-XXXX-XXXX sin letras confusas', () => {
    const code = generateDemoCode();
    expect(code).toMatch(/^WV-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });

  it('el hash ignora mayúsculas, espacios y guiones', () => {
    expect(hashDemoCode('wv-ab12-cd34-ef56')).toBe(hashDemoCode(' WVAB12 CD34EF56 '));
    expect(hashDemoCode('WV-AB12-CD34-EF56')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDemoCode('WV-AB12-CD34-EF57')).not.toBe(hashDemoCode('WV-AB12-CD34-EF56'));
  });
});

describe('inviteRejection', () => {
  it('deja pasar una vigente', () => {
    expect(inviteRejection(valid, now, 'bot')).toBeNull();
  });

  it('rechaza inexistente, revocada, vencida y sin usos', () => {
    expect(inviteRejection(undefined, now, 'bot')?.code).toBe('DEMO_CODE_INVALID');
    expect(inviteRejection({ ...valid, revoked_at: now }, now, 'bot')?.code).toBe(
      'DEMO_CODE_REVOKED',
    );
    expect(inviteRejection({ ...valid, expires_at: now }, now, 'bot')?.code).toBe(
      'DEMO_CODE_EXPIRED',
    );
    const used = inviteRejection({ ...valid, used: 3 }, now, 'signup');
    expect(used?.code).toBe('DEMO_CODE_EXHAUSTED');
    expect(used?.message).toMatch(/crear una cuenta/);
  });
});

describe('check', () => {
  // Sin base: estos casos cortan antes de consultarla.
  const invites = createDemoInvites({ db: {} as Kysely<Database>, now: () => now });

  it('sin código pide uno', async () => {
    await expect(
      invites.check(createMemoryLimitStore(), { code: ' ', kind: 'bot', who: 'ip' }),
    ).rejects.toMatchObject({ status: 401, code: 'DEMO_CODE_REQUIRED' });
  });

  it('pasado el tope de fallos de la IP responde 429 sin mirar la base', async () => {
    const store = createMemoryLimitStore();
    for (let i = 0; i < DEMO_CODE_FAILS.limit; i++) {
      await store.hit('demo-code-fail|ip', DEMO_CODE_FAILS.windowMs);
    }
    await expect(
      invites.check(store, { code: 'WV-AAAA-BBBB-CCCC', kind: 'bot', who: 'ip' }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });
});
