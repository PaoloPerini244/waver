import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { AppError } from '../../http/errors.ts';

export interface CronDeps {
  cronSecret: string;
  /** Tareas vencidas: cada una es idempotente (si una corrida falla, la siguiente se pone al día). */
  tasks: Record<string, () => Promise<number>>;
  /** Procesa la cola (los mails que encolaron las tareas). */
  drain: () => Promise<void>;
  /** Pulso para el panel de la plataforma: cuándo corrió y qué tareas fallaron. */
  onRun?: (run: { failed: string[] }) => Promise<void>;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * `POST /internal/cron`: lo llama el Cloudflare Worker una vez por hora con `X-Cron-Secret`.
 * Una tarea que falla no frena a las demás; si alguna falló responde 500 (el Worker lo cuenta
 * como falla) con lo que sí se hizo.
 */
export function cronRoutes({ cronSecret, tasks, drain, onRun }: CronDeps): Router {
  const router = Router();
  router.post('/cron', async (req, res) => {
    const given = req.get('X-Cron-Secret') ?? '';
    if (!timingSafeEqual(digest(given), digest(cronSecret))) {
      throw new AppError(401, 'UNAUTHENTICATED', 'No autorizado');
    }
    const results: Record<string, number> = {};
    const failed: string[] = [];
    for (const [name, task] of Object.entries(tasks)) {
      try {
        results[name] = await task();
      } catch (err) {
        req.log.error({ err, task: name }, 'falló una tarea programada');
        failed.push(name);
      }
    }
    await drain();
    await onRun?.({ failed });
    if (failed.length > 0) res.status(500).json({ ...results, failed });
    else res.json(results);
  });
  return router;
}
