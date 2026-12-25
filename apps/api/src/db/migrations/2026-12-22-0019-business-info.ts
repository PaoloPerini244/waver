import { sql, type Kysely } from 'kysely';

// Información del negocio para el chat (políticas, servicios, preguntas frecuentes): el bot la
// parte en pedazos y busca los que sirven (`buscar_info_del_negocio`) en vez de mandarla entera en
// el prompt. Solo la ven el panel y el bot; la página pública no la devuelve.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('businesses')
    .addColumn('info_text', 'text', (col) => col.check(sql`char_length(info_text) <= 20000`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('businesses').dropColumn('info_text').execute();
}
