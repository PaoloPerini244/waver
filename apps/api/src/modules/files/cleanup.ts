import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../../db/schema.ts';
import type { FileStorage } from './storage.ts';

export type FilesCleanup = ReturnType<typeof createFilesCleanup>;

export interface FilesCleanupDeps {
  db: Kysely<Database>;
  logger: Logger;
  storage?: FileStorage | undefined;
  now?: () => Date;
}

/** Una subida que no se confirmó en un día quedó abandonada. */
const ORPHAN_AFTER_MS = 86_400_000;

/**
 * Tarea programada: borra las subidas abandonadas (la URL prefirmada se pidió pero nunca se
 * confirmó). Viven en el bucket privado con la clave `uploads/…`. Sin almacenamiento no hace nada.
 */
export function createFilesCleanup({
  db,
  logger,
  storage,
  now = () => new Date(),
}: FilesCleanupDeps) {
  return {
    async purgeOrphans(): Promise<number> {
      if (!storage) return 0;
      const orphans = await db
        .selectFrom('files')
        .select(['id', 'storage_key'])
        .where('status', '=', 'pending')
        .where('created_at', '<', new Date(now().getTime() - ORPHAN_AFTER_MS))
        .limit(200)
        .execute();
      for (const file of orphans) {
        await storage.delete('private', file.storage_key);
        await db.deleteFrom('files').where('id', '=', file.id).execute();
      }
      if (orphans.length > 0)
        logger.info({ deleted: orphans.length }, 'subidas abandonadas borradas');
      return orphans.length;
    },
  };
}
