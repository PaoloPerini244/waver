import { sql, type Kysely } from 'kysely';

// Portada con permiso (ficha «Bot de turnos con IA»): el bot de `/probar` y crear cuenta piden un
// código que da el dueño del portafolio (`demo:invite`). Se guarda el hash, nunca el código.
// `kind` separa los dos usos: `bot` cuenta mensajes, `signup` cuenta cuentas creadas. El reinicio
// nocturno de la demo no toca esta tabla.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('demo_invites')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('code_hash', 'text', (c) => c.notNull().unique())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('label', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
    .addColumn('max_uses', 'integer', (c) => c.notNull())
    .addColumn('used', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('revoked_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'demo_invites_check',
      sql`kind in ('bot', 'signup') and max_uses > 0 and used >= 0 and length(label) between 1 and 120`,
    )
    .execute();
  await db.schema
    .createIndex('demo_invites_created_idx')
    .on('demo_invites')
    .column('created_at')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('demo_invites').execute();
}
