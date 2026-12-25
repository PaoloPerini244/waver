import { sql, type Kysely } from 'kysely';

// citext: mails sin distinguir mayúsculas (ver 🗄️ Base de datos › Convenciones).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists citext`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop extension if exists citext`.execute(db);
}
