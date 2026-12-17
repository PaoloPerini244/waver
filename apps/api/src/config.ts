import { z } from 'zod';

const optional = z
  .string()
  .trim()
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const secret = z.string().min(32, 'tiene que tener 32 caracteres o más');

const s3Keys = [
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_BUCKET_PUBLIC',
  'S3_BUCKET_PRIVATE',
  'S3_PUBLIC_BASE_URL',
] as const;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3100),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    APP_URL: z.url(),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_URL_DIRECT: z.url({ protocol: /^postgres(ql)?$/ }),
    SESSION_SECRET: secret,
    CRON_SECRET: secret,
    /** Lo comparte con el Worker del front en Cloudflare (D44); obligatorio en producción. */
    PROXY_SECRET: secret.optional(),
    /** Cifra los secretos del segundo factor (TOTP) en la base; obligatoria en producción. */
    MFA_KEY: secret.optional(),
    /** Bot de `/probar` (ficha «Bot de turnos con IA»): sin key ni `BOT_FAKE_LLM`, responde 503. */
    GEMINI_API_KEY: optional.pipe(z.string().min(1).optional()),
    BOT_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    /** LLM falso para tests y E2E (sin clave); en producción, rechazado. */
    BOT_FAKE_LLM: z.stringbool().default(false),
    BOT_DAILY_BUDGET_USD: z.coerce.number().positive().default(1),
    BOT_MAX_PER_SESSION: z.coerce.number().int().positive().default(20),
    /** `gmail-api` y `resend` mandan por HTTPS: Render free bloquea los puertos SMTP (D55, D56). */
    /** Mails (separados por coma) que entran al panel de la plataforma; vacío, nadie. */
    PLATFORM_ADMINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.email())),
    MAIL_PROVIDER: z.enum(['ethereal', 'gmail', 'gmail-api', 'resend']).default('ethereal'),
    SMTP_USER: optional,
    SMTP_PASS: optional,
    GMAIL_CLIENT_ID: optional,
    GMAIL_CLIENT_SECRET: optional,
    GMAIL_REFRESH_TOKEN: optional,
    RESEND_API_KEY: optional,
    /** A dónde van las respuestas a los mails (el remitente es un no-reply del dominio). */
    MAIL_REPLY_TO: optional.pipe(z.email().optional()),
    MAIL_FROM: z.string().min(1).default('Waver <no-reply@waver.local>'),
    S3_ENDPOINT: optional.pipe(z.url({ protocol: /^https$/ }).optional()),
    S3_REGION: optional,
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,
    S3_BUCKET_PUBLIC: optional,
    S3_BUCKET_PRIVATE: optional,
    S3_PUBLIC_BASE_URL: optional.pipe(z.url({ protocol: /^https$/ }).optional()),
  })
  .superRefine((env, ctx) => {
    // Fallar cerrado: una APP_URL con https es un ambiente público y tiene que correr como
    // producción (si no, los mails con enlaces irían al log y el almacenamiento sería opcional).
    if (new URL(env.APP_URL).protocol === 'https:' && env.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['NODE_ENV'],
        message: 'tiene que ser production con una APP_URL https',
      });
    }
    if (env.NODE_ENV === 'production' && env.MAIL_PROVIDER === 'ethereal') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_PROVIDER'],
        message: 'en producción tiene que ser resend, gmail-api o gmail',
      });
    }
    if (env.NODE_ENV === 'production' && !env.MFA_KEY) {
      ctx.addIssue({ code: 'custom', path: ['MFA_KEY'], message: 'es obligatoria' });
    }
    if (env.NODE_ENV === 'production' && env.BOT_FAKE_LLM) {
      ctx.addIssue({ code: 'custom', path: ['BOT_FAKE_LLM'], message: 'no va en producción' });
    }
    if (env.NODE_ENV === 'production' && !env.PROXY_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['PROXY_SECRET'], message: 'es obligatoria' });
    }
    if (env.MAIL_PROVIDER === 'resend') {
      if (!env.RESEND_API_KEY) {
        ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'es obligatoria' });
      }
    } else if (env.MAIL_PROVIDER === 'gmail-api') {
      for (const key of [
        'GMAIL_CLIENT_ID',
        'GMAIL_CLIENT_SECRET',
        'GMAIL_REFRESH_TOKEN',
      ] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'es obligatoria' });
      }
    } else if (env.MAIL_PROVIDER === 'gmail' || env.NODE_ENV === 'production') {
      for (const key of ['SMTP_USER', 'SMTP_PASS'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'es obligatoria' });
      }
    }
    // El almacenamiento (S3) es opcional en desarrollo hasta que existan las subidas; en producción, obligatorio.
    const s3Set = s3Keys.filter((key) => env[key]);
    if (env.NODE_ENV === 'production' || s3Set.length > 0) {
      for (const key of s3Keys) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'es obligatoria' });
      }
    }
  });

export type Config = z.infer<typeof envSchema>;

/** Valida las variables de entorno. Si falta algo, la API no arranca. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuración inválida:\n${problems}`);
  }
  return result.data;
}
