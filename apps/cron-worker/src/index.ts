import { runCron, type Env } from './run.ts';

/** Worker de cron de Waver (ver 🔌 Servicios externos › Cloudflare Worker). */
export default {
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(runCron(env));
  },
} satisfies ExportedHandler<Env>;
