import { sql, type Kysely } from 'kysely';

// Código para crear cuenta por rol (📒 Decisiones): `role` null es la cuenta libre de siempre (arma
// su negocio); con rol, la cuenta nueva recibe un negocio de ejemplo propio donde entra con ese rol
// (ver `modules/demo/sandbox.ts`). Solo los códigos `signup` llevan rol.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('demo_invites').addColumn('role', 'text').execute();
  await db.schema
    .alterTable('demo_invites')
    .addCheckConstraint(
      'demo_invites_role_check',
      sql`role is null or (kind = 'signup' and role in ('admin', 'staff'))`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('demo_invites').dropConstraint('demo_invites_role_check').execute();
  await db.schema.alterTable('demo_invites').dropColumn('role').execute();
}
