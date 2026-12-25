// Invitaciones de la portada: el código se imprime una sola vez (en la base queda solo su hash).
//
//   pnpm --filter @waver/api demo:invite --label "Empresa X" [--days 7] [--messages 60]
//   pnpm --filter @waver/api demo:invite --signup --label "Empresa X" [--days 7] [--messages 1]
//   pnpm --filter @waver/api demo:invite --all-roles --label "Empresa X" [--days 30]
//   pnpm --filter @waver/api demo:invite --role STAFF --label "Empresa X"
//   pnpm --filter @waver/api demo:invite --list
//   pnpm --filter @waver/api demo:invite --revoke WV-XXXX-XXXX-XXXX   (o el id de --list)
//
// Usa `MIGRATION_DATABASE_URL` (el dueño) del `.env`, que es la base de DESARROLLO. Para
// producción: `scripts/demo-invite-prod.sh …` (toma la cadena de `turnok-prod` con neonctl).
// Antes de escribir muestra el host de la base, para ver a cuál va.
// Con `--signup`, `--messages` es la cantidad de cuentas que puede crear (1 por defecto).
// `--role ADMIN|STAFF` (implica `--signup`): la cuenta entra con ese rol a su propio negocio de
// ejemplo. `--all-roles` imprime un código por rol (lo que se le pasa a quien quiere probar).
// Solo ADMIN y STAFF: mirar (la demo pública) no lleva código y un rol de solo lectura se
// rechaza; el admin de plataforma nunca.
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createDatabase } from '../db/database.ts';
import {
  generateDemoCode,
  hashDemoCode,
  inviteRoles,
  parseInviteRole,
} from '../modules/demo/invites.ts';

const { values: args } = parseArgs({
  options: {
    label: { type: 'string' },
    days: { type: 'string', default: '7' },
    messages: { type: 'string' },
    list: { type: 'boolean', default: false },
    signup: { type: 'boolean', default: false },
    role: { type: 'string' },
    'all-roles': { type: 'boolean', default: false },
    revoke: { type: 'string' },
  },
});

const url = z.url({ protocol: /^postgres(ql)?$/ }).safeParse(process.env.MIGRATION_DATABASE_URL);
if (!url.success) throw new Error('Falta MIGRATION_DATABASE_URL (la URL del dueño de la base)');
const target = new URL(url.data);
console.log(`Base: ${target.hostname}${target.pathname}`);
const db = createDatabase(url.data, { max: 1 });

try {
  if (args.list) {
    const rows = await db
      .selectFrom('demo_invites')
      .select(['id', 'kind', 'role', 'label', 'expires_at', 'max_uses', 'used', 'revoked_at'])
      .orderBy('created_at', 'desc')
      .execute();
    const now = new Date();
    console.table(
      rows.map((r) => ({
        id: r.id,
        tipo: r.kind === 'signup' ? `cuenta${r.role ? ` ${r.role.toUpperCase()}` : ''}` : 'bot',
        para: r.label,
        vence: r.expires_at.toISOString().slice(0, 16).replace('T', ' '),
        usos: `${r.used}/${r.max_uses}`,
        estado: r.revoked_at ? 'revocada' : r.expires_at <= now ? 'vencida' : 'vigente',
      })),
    );
  } else if (args.revoke) {
    const target = args.revoke.trim();
    const byId = z.uuid().safeParse(target).success;
    const res = await db
      .updateTable('demo_invites')
      .set({ revoked_at: new Date() })
      .where(byId ? 'id' : 'code_hash', '=', byId ? target : hashDemoCode(target))
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    console.log(
      Number(res.numUpdatedRows) > 0
        ? 'Invitación revocada.'
        : 'No encontré una invitación activa con eso.',
    );
  } else {
    const label = z.string().trim().min(1).max(110).parse(args.label);
    const days = z.coerce.number().int().min(1).max(90).parse(args.days);
    const roles = args['all-roles'] ? inviteRoles : args.role ? [parseInviteRole(args.role)] : [];
    const signup = args.signup || roles.length > 0;
    const uses = z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .parse(args.messages ?? (signup ? 1 : 60));
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60_000);
    const vence = expiresAt.toLocaleDateString('es-AR');
    const codes: { role: string | null; code: string }[] = [];
    for (const role of roles.length > 0 ? roles : [null]) {
      const code = generateDemoCode();
      await db
        .insertInto('demo_invites')
        .values({
          code_hash: hashDemoCode(code),
          kind: signup ? 'signup' : 'bot',
          role: role ? (role.toLowerCase() as 'admin' | 'staff') : null,
          label: role ? `${label} (${role})` : label,
          expires_at: expiresAt,
          max_uses: uses,
        })
        .execute();
      codes.push({ role, code });
    }
    console.log(
      signup
        ? `Código para crear cuenta, para ${label}: vence el ${vence}, ${uses} cuenta(s) cada uno.`
        : `Invitación al bot para ${label}: vence el ${vence}, ${uses} mensajes.`,
    );
    for (const { role, code } of codes) {
      const como = role === 'ADMIN' ? ' (administradora)' : role === 'STAFF' ? ' (empleada)' : '';
      console.log(`\n  Código${como}: ${code}`);
    }
    console.log('\nGuardalo ahora: no se vuelve a mostrar.');
  }
} finally {
  await db.destroy();
}
