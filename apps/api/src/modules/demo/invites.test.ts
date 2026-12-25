import { slugSchema } from '@waver/shared';
import { describe, expect, it } from 'vitest';
import { createMemoryLimitStore } from '../../http/rate-limit.ts';
import {
  DEMO_CODE_FAILS,
  createDemoInvites,
  generateDemoCode,
  hashDemoCode,
  inviteRejection,
  inviteRoles,
  parseInviteRole,
  type DemoInviteRow,
} from './invites.ts';
import { sandboxSlug } from './sandbox.ts';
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
  role: null,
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

describe('negocio de ejemplo del código por rol', () => {
  it('el enlace es válido y distinto cada vez', () => {
    const slugs = Array.from({ length: 20 }, () => sandboxSlug());
    for (const slug of slugs) expect(slugSchema.parse(slug)).toBe(slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('roles con código', () => {
  it('--all-roles da solo ADMIN y STAFF', () => {
    expect(inviteRoles).toEqual(['ADMIN', 'STAFF']);
  });

  it('acepta ADMIN y STAFF sin importar mayúsculas', () => {
    expect(parseInviteRole(' staff ')).toBe('STAFF');
    expect(parseInviteRole('Admin')).toBe('ADMIN');
  });

  it('rechaza los de solo mirar: no llevan código', () => {
    for (const role of ['lectura', 'READONLY', 'viewer', 'demo', 'cliente']) {
      expect(() => parseInviteRole(role)).toThrow(/solo mirar: no lleva código/);
    }
  });

  it('nunca da el admin de plataforma', () => {
    expect(() => parseInviteRole('PLATFORM_ADMIN')).toThrow(/plataforma nunca/);
  });

  it('rechaza un rol desconocido', () => {
    expect(() => parseInviteRole('dueño')).toThrow(/Rol desconocido/);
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
