import { sql, type Kysely, type Transaction } from 'kysely';
import { demoPassword, demoSlug, demoUsers, legacyDemoCustomerEmail } from '@waver/shared';
import { z } from 'zod';
import { createDatabase } from '../db/database.ts';
import type { Database } from '../db/schema.ts';
import { hashPassword } from '../modules/accounts/passwords.ts';
import { insertExampleBusiness } from '../modules/demo/example-business.ts';

/**
 * Datos de la demo pública (🚀 Deploy › Demo pública). Se puede correr las veces que haga falta:
 * borra el negocio de la demo con todo lo suyo y lo vuelve a crear, y deja a los tres usuarios de
 * prueba con su nombre y contraseña originales. El reinicio nocturno lo corre desde Actions.
 * Los mails a `@demo.waver` no salen (van al log).
 */
const [adminUser, staffUser] = demoUsers;

async function upsertUser(trx: Transaction<Database>, user: (typeof demoUsers)[number]) {
  const { email, name, legacyEmail } = user;
  const passwordHash = await hashPassword(demoPassword);
  // La contraseña de la demo es pública: el segundo factor no es obligatorio (D53).
  const values = {
    name,
    password_hash: passwordHash,
    email_verified_at: new Date(),
    mfa_exempt: true,
    // Quien usó la demo pudo prender el segundo factor: se apaga.
    totp_secret: null,
    totp_enabled_at: null,
    totp_last_step: null,
    totp_pending_secret: null,
    totp_pending_expires_at: null,
  };
  // Las cuentas de cuando la app se llamaba turnOK pasan al mail nuevo.
  const existing = await trx
    .selectFrom('users')
    .select('id')
    .where('email', 'in', [email, legacyEmail])
    .orderBy(sql`email = ${email}`, 'desc')
    .executeTakeFirst();
  if (existing) {
    await trx
      .updateTable('users')
      .set({ ...values, email })
      .where('id', '=', existing.id)
      .execute();
    for (const table of ['sessions', 'recovery_codes', 'login_challenges'] as const) {
      await trx.deleteFrom(table).where('user_id', '=', existing.id).execute();
    }
    return { id: existing.id, email, name };
  }
  const { id } = await trx
    .insertInto('users')
    .values({ email, ...values })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id, email, name };
}

/** Borra el negocio de la demo con todo lo que cuelga de él (las tablas no borran en cascada). */
async function deleteDemoBusiness(trx: Transaction<Database>) {
  const business = await trx
    .selectFrom('businesses')
    .select('id')
    .where('slug', '=', demoSlug)
    .executeTakeFirst();
  if (!business) return;
  const byBusiness = [
    'audit_log',
    'product_events',
    'notifications_sent',
    'payment_receipts',
    'bookings',
    'business_customers',
    'custom_fields',
    'time_off',
    'availability_rules',
    'resource_services',
    'invitations',
    'business_members',
    'services',
    'resources',
    'business_settings',
    'business_slug_history',
  ] as const;
  for (const table of byBusiness) {
    await trx.deleteFrom(table).where('business_id', '=', business.id).execute();
  }
  await trx
    .updateTable('businesses')
    .set({ photo_file_id: null })
    .where('id', '=', business.id)
    .execute();
  await trx.deleteFrom('files').where('business_id', '=', business.id).execute();
  await trx.deleteFrom('businesses').where('id', '=', business.id).execute();
}

export async function seedDemo(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await deleteDemoBusiness(trx);
    const admin = await upsertUser(trx, adminUser);
    const staff = await upsertUser(trx, staffUser);
    // El cliente de la demo ya no tiene cuenta (reserva sin entrar): se borra la de antes.
    await trx.deleteFrom('users').where('email', '=', legacyDemoCustomerEmail).execute();

    await insertExampleBusiness(trx, {
      slug: demoSlug,
      name: 'Peluquería Demo',
      description: 'Negocio de prueba de Waver. Sacá un turno: los datos se reinician cada noche.',
      adminUserId: admin.id,
      staffUserId: staff.id,
    });
  });
}

if (import.meta.main) {
  const url = z.url({ protocol: /^postgres(ql)?$/ }).safeParse(process.env.MIGRATION_DATABASE_URL);
  if (!url.success) {
    console.error('Falta MIGRATION_DATABASE_URL (cadena directa del dueño de la base) en el .env');
    process.exit(1);
  }
  const db = createDatabase(url.data, { max: 1 });
  try {
    await seedDemo(db);
    console.log(`Demo lista: /${demoSlug} (usuarios @demo.waver, contraseña ${demoPassword}).`);
  } finally {
    await db.destroy();
  }
}
