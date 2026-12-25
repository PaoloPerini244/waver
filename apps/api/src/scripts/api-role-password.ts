import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { sql } from 'kysely';
import { z } from 'zod';
import { createDatabase } from '../db/database.ts';

/**
 * Le da una contraseña nueva a `turnok_api` (el usuario de la API) y escribe sus cadenas de
 * conexión, `DATABASE_URL` (pooler) y `DATABASE_URL_DIRECT`, en el archivo de variables que se
 * indique, sin mostrarlas. Neon solo acepta la contraseña en texto plano (la guarda como SCRAM).
 *
 * Uso: pnpm db:api-role <archivo .env>   (con MIGRATION_DATABASE_URL del dueño en el entorno)
 */

/** Cadenas de la API a partir de la del dueño: otro usuario y, en Neon, el host del pooler. */
export function apiUrls(ownerUrl: string, password: string): { pooled: string; direct: string } {
  const direct = new URL(ownerUrl);
  direct.username = 'turnok_api';
  direct.password = password;
  const pooled = new URL(direct);
  const [endpoint = '', ...rest] = pooled.hostname.split('.');
  if (pooled.hostname.endsWith('.neon.tech') && !endpoint.endsWith('-pooler')) {
    pooled.hostname = [`${endpoint}-pooler`, ...rest].join('.');
  }
  return { pooled: pooled.toString(), direct: direct.toString() };
}

/** Reemplaza (o agrega) `NOMBRE=valor` en el texto de un archivo de variables. */
export function setEnvLines(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [name, value] of Object.entries(values)) {
    const line = `${name}=${value}`;
    const pattern = new RegExp(`^${name}=.*$`, 'm');
    out = pattern.test(out)
      ? out.replace(pattern, () => line)
      : `${out.replace(/\n?$/, '\n')}${line}\n`;
  }
  return out;
}

if (import.meta.main) {
  const ownerUrl = z
    .url({ protocol: /^postgres(ql)?$/ })
    .safeParse(process.env.MIGRATION_DATABASE_URL);
  const file = process.argv[2];
  if (!ownerUrl.success || !file) {
    console.error('Uso: MIGRATION_DATABASE_URL=… pnpm db:api-role <archivo .env>');
    process.exit(1);
  }
  const password = randomBytes(32).toString('base64url');
  const db = createDatabase(ownerUrl.data, { max: 1 });
  try {
    await sql`alter role turnok_api password ${sql.lit(password)}`.execute(db);
  } finally {
    await db.destroy();
  }
  const { pooled, direct } = apiUrls(ownerUrl.data, password);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeFileSync(file, setEnvLines(before, { DATABASE_URL: pooled, DATABASE_URL_DIRECT: direct }));
  chmodSync(file, 0o600);
  console.log(`✔ Contraseña nueva de turnok_api; DATABASE_URL y DATABASE_URL_DIRECT en ${file}.`);
}
