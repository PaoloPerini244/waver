import { randomInt } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';
import { insertExampleBusiness } from './example-business.ts';

/**
 * Código de crear cuenta por rol (`demo:invite --role`/`--all-roles`): la cuenta nueva recibe su
 * propia peluquería de ejemplo y entra con ese rol (ADMIN la administra; STAFF es «Ana» y ve su
 * agenda). Es propia y no la del demo público porque el demo se borra cada noche (perdería la
 * membresía) y una administradora invitada podría cambiarle el nombre o los datos a todos.
 * Como las cuentas de la demo, no se le exige el segundo factor (D53).
 */
const SLUG_CHARS = '0123456789abcdefghjkmnpqrstvwxyz';

export function sandboxSlug(): string {
  const tail = Array.from({ length: 8 }, () => SLUG_CHARS[randomInt(SLUG_CHARS.length)]).join('');
  return `ejemplo-${tail}`;
}

export async function createDemoSandbox(
  trx: Kysely<Database>,
  { userId, role }: { userId: string; role: 'ADMIN' | 'STAFF' },
): Promise<{ businessId: string; slug: string }> {
  const slug = sandboxSlug();
  const { businessId } = await insertExampleBusiness(trx, {
    slug,
    name: 'Peluquería de ejemplo',
    description:
      'Negocio de ejemplo de Waver para conocer el panel. Los turnos y clientes son de prueba.',
    adminUserId: role === 'ADMIN' ? userId : null,
    staffUserId: role === 'STAFF' ? userId : null,
  });
  await trx.updateTable('users').set({ mfa_exempt: true }).where('id', '=', userId).execute();
  return { businessId, slug };
}
