import { CompiledQuery, type Kysely } from 'kysely';
import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Database } from '../../db/schema.ts';

export type JobHandler = (data: unknown) => Promise<void>;

export interface JobQueue {
  /** Registra un tipo de trabajo y su cola (con reintentos y cola de fallidos). */
  register(name: string, handler: JobHandler): Promise<void>;
  /**
   * Encola un trabajo dentro de la transacción `trx`: si la transacción se deshace,
   * el trabajo tampoco existe (patrón outbox).
   */
  send(trx: Kysely<Database>, name: string, data: object): Promise<void>;
  /** Procesa todo lo pendiente. Las corridas se encadenan: nunca dos a la vez. */
  drain(): Promise<void>;
  /** Devuelve a la cola lo que quedó tomado por un proceso que se cortó (lo llama el cron). */
  maintain(): Promise<void>;
  stop(): Promise<void>;
}

const deadLetterQueue = 'jobs.failed';

/**
 * Cola sobre pg-boss **sin consulta continua** (Neon cobra cómputo por hora prendida):
 * no hay `work()` ni supervisión periódica; los trabajos se procesan a demanda con
 * `drain()`, apenas se confirma la transacción que los creó.
 */
export async function createJobQueue(connectionString: string, logger: Logger): Promise<JobQueue> {
  const boss = new PgBoss({
    connectionString,
    supervise: false,
    schedule: false,
    registerInstance: false,
    // El esquema lo instala y lo actualiza db:migrate: la API no tiene permisos para eso.
    migrate: false,
  });
  boss.on('error', (err) => logger.error({ err }, 'error de pg-boss'));
  await boss.start();
  if (!(await boss.getQueue(deadLetterQueue))) await boss.createQueue(deadLetterQueue);

  const handlers = new Map<string, JobHandler>();
  let running = Promise.resolve();

  async function runPending() {
    for (const [name, handler] of handlers) {
      for (;;) {
        const jobs = await boss.fetch<object>(name, { batchSize: 10 });
        if (jobs.length === 0) break;
        for (const job of jobs) {
          try {
            await handler(job.data);
            await boss.complete(name, job);
          } catch (err) {
            logger.warn({ err, job: { id: job.id, name } }, 'falló un trabajo; se reintenta');
            await boss.fail(name, job, {
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }
  }

  return {
    async register(name, handler) {
      if (!(await boss.getQueue(name))) {
        await boss.createQueue(name, {
          retryLimit: 3,
          retryDelay: 30,
          retryBackoff: true,
          expireInSeconds: 120,
          deadLetter: deadLetterQueue,
        });
      }
      handlers.set(name, handler);
    },
    async send(trx, name, data) {
      const db = {
        executeSql: async (text: string, values: unknown[] = []) => {
          const result = await trx.executeQuery(CompiledQuery.raw(text, values));
          return { rows: result.rows as unknown[] };
        },
      };
      await boss.send(name, data, { db });
    },
    drain() {
      running = running.then(runPending).catch((err: unknown) => {
        logger.error({ err }, 'no se pudo procesar la cola');
      });
      return running;
    },
    async maintain() {
      try {
        await boss.supervise();
      } catch (err) {
        logger.error({ err }, 'no se pudo mantener la cola');
      }
    },
    async stop() {
      await running;
      await boss.stop({ graceful: true, timeout: 5000 });
    },
  };
}
