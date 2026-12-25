import { PgBoss } from 'pg-boss';
import { z } from 'zod';
import { createDatabase } from './database.ts';
import { migrateToLatest } from './migrator.ts';
import { grantApiRole } from './roles.ts';

// Las migraciones van con el dueño de la base y por la conexión directa de Neon (sin pooler).
// La API usa otro usuario, sin permisos para cambiar el esquema (ver 🔐 Seguridad › Roles).
const url = z.url({ protocol: /^postgres(ql)?$/ }).safeParse(process.env.MIGRATION_DATABASE_URL);
if (!url.success) {
  console.error('Falta MIGRATION_DATABASE_URL (cadena directa del dueño de la base) en el .env');
  process.exit(1);
}

// Primero la cola de pg-boss (crea o actualiza su esquema): la API arranca sin poder crearlo.
const boss = new PgBoss({
  connectionString: url.data,
  supervise: false,
  schedule: false,
  registerInstance: false,
});
await boss.start();
await boss.stop({ graceful: false });

const db = createDatabase(url.data, { max: 1 });
const { error, results = [] } = await migrateToLatest(db);
if (!error) await grantApiRole(db);
await db.destroy();

for (const result of results) {
  const mark = result.status === 'Success' ? '✔' : '✘';
  console.log(`${mark} ${result.migrationName} (${result.status})`);
}
if (error) {
  console.error('Falló la migración:', error);
  process.exit(1);
}
console.log(results.length === 0 ? 'La base ya está al día.' : 'Migraciones aplicadas.');
