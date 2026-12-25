import { createHash, randomInt } from 'node:crypto';
import { normalizeDemoCode, type DemoAccessResponse, type DemoInviteKind } from '@waver/shared';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import type { LimitStore } from '../../http/rate-limit.ts';

// Portada con permiso (copiado de Fasttrack, adaptado): el código lo da el dueño del portafolio
// (`demo:invite`) y se guarda solo su hash. `bot` descuenta un mensaje por mensaje al bot;
// `signup` descuenta uno por cuenta creada. Comprobar sin consumir no descuenta nada.

/** Sin I, L, O ni U (Crockford): no se confunden al dictarlo. 12 caracteres = 60 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateDemoCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `WV-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export function hashDemoCode(code: string): string {
  return createHash('sha256').update(normalizeDemoCode(code)).digest('hex');
}

/**
 * Roles que llevan código de crear cuenta: solo ADMIN y STAFF. Mirar (la demo pública) no lleva
 * código, y el admin de plataforma nunca se da con una invitación.
 */
export const inviteRoles = ['ADMIN', 'STAFF'] as const;
export type InviteRole = (typeof inviteRoles)[number];

/** `--role` del script: acepta ADMIN o STAFF (sin importar mayúsculas) o explica por qué no. */
export function parseInviteRole(value: string): InviteRole {
  const role = value.trim().toUpperCase();
  if ((inviteRoles as readonly string[]).includes(role)) return role as InviteRole;
  if (/^(PLATFORM|PLATAFORMA|SUPER|ROOT)/.test(role)) {
    throw new Error('El admin de plataforma nunca se da con un código (es PLATFORM_ADMINS).');
  }
  if (/^(READ|LECTURA|SOLO|VIEW|VIEWER|GUEST|INVITAD|DEMO|MIRAR|CLIENT)/.test(role)) {
    throw new Error(
      `«${value}» es de solo mirar: no lleva código, se usa la demo pública. Roles con código: ADMIN y STAFF.`,
    );
  }
  throw new Error(`Rol desconocido «${value}». Roles con código: ADMIN y STAFF.`);
}

/** Intentos fallidos por IP antes de frenar (para adivinar códigos). */
export const DEMO_CODE_FAILS = { limit: 20, windowMs: 60 * 60_000 };

export interface DemoInviteRow {
  id: string;
  label: string;
  expires_at: Date;
  max_uses: number;
  used: number;
  revoked_at: Date | null;
  role: 'admin' | 'staff' | null;
}

function exhausted(kind: DemoInviteKind): AppError {
  return kind === 'signup'
    ? new AppError(403, 'DEMO_CODE_EXHAUSTED', 'El código ya se usó para crear una cuenta')
    : new AppError(403, 'DEMO_CODE_EXHAUSTED', 'El código ya usó todos sus mensajes');
}

/** Por qué no sirve una invitación (o `null` si sirve). */
export function inviteRejection(
  invite: DemoInviteRow | undefined,
  now: Date,
  kind: DemoInviteKind,
): AppError | null {
  if (!invite) return new AppError(401, 'DEMO_CODE_INVALID', 'El código no es válido');
  if (invite.revoked_at)
    return new AppError(403, 'DEMO_CODE_REVOKED', 'El código ya no está activo');
  if (invite.expires_at <= now) return new AppError(403, 'DEMO_CODE_EXPIRED', 'El código venció');
  if (invite.used >= invite.max_uses) return exhausted(kind);
  return null;
}

export interface CheckInviteInput {
  code: string | undefined;
  kind: DemoInviteKind;
  /** Quién intenta (la IP): los códigos inexistentes suman a su tope de fallos. */
  who: string;
  /** Descuenta un uso (mensaje o cuenta) si sirve. */
  consume?: boolean;
}

export type DemoInvites = ReturnType<typeof createDemoInvites>;

export function createDemoInvites({
  db,
  now = () => new Date(),
}: {
  db: Kysely<Database>;
  now?: () => Date;
}) {
  const columns = ['id', 'label', 'expires_at', 'max_uses', 'used', 'revoked_at', 'role'] as const;
  return {
    /**
     * Comprueba el código (y, con `consume`, descuenta un uso). Un código del bot no sirve para
     * crear cuenta ni al revés. Pasado el tope de fallos de la IP, responde 429 sin mirar la base.
     */
    async check(
      store: LimitStore,
      { code, kind, who, consume = false }: CheckInviteInput,
    ): Promise<DemoAccessResponse & { inviteId: string }> {
      if (!code?.trim()) {
        throw new AppError(401, 'DEMO_CODE_REQUIRED', 'Hace falta un código de invitación');
      }
      const failKey = `demo-code-fail|${who}`;
      if ((await store.count(failKey)) >= DEMO_CODE_FAILS.limit) {
        throw new AppError(429, 'RATE_LIMITED', 'Demasiados códigos inválidos. Probá en un rato.');
      }
      const codeHash = hashDemoCode(code);
      const at = now();
      const consumed = consume
        ? await db
            .updateTable('demo_invites')
            .set({ used: sql<number>`used + 1` })
            .where('code_hash', '=', codeHash)
            .where('kind', '=', kind)
            .where('revoked_at', 'is', null)
            .where('expires_at', '>', at)
            .where('used', '<', sql<number>`max_uses`)
            .returning(columns)
            .executeTakeFirst()
        : undefined;
      const found =
        consumed ??
        (await db
          .selectFrom('demo_invites')
          .select(columns)
          .where('code_hash', '=', codeHash)
          .where('kind', '=', kind)
          .executeTakeFirst());
      // Si el update no devolvió nada, no sirve aunque la lectura la vea bien (otro gastó el último).
      const error = consumed
        ? null
        : (inviteRejection(found, at, kind) ?? (consume ? exhausted(kind) : null));
      if (error) {
        if (!found) await store.hit(failKey, DEMO_CODE_FAILS.windowMs);
        throw error;
      }
      const ok = found as DemoInviteRow;
      return {
        label: ok.label,
        expiresAt: ok.expires_at.toISOString(),
        remaining: ok.max_uses - ok.used,
        role: ok.role ? (ok.role.toUpperCase() as 'ADMIN' | 'STAFF') : null,
        inviteId: ok.id,
      };
    },
  };
}
