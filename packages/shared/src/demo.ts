import { z } from 'zod';
import { memberRoleSchema } from './accounts.ts';
import { bookingStatusSchema } from './bookings.ts';

/**
 * Demo pública (🚀 Deploy › Demo pública): usuarios de prueba que se muestran en el login y en el
 * README. Los carga `pnpm db:seed` y se reinician cada noche. Sus mails no salen (van al log).
 */
export const demoSlug = 'peluqueria-demo';
export const demoPassword = 'waver-demo-2026';
export const demoUsers = [
  {
    role: 'Administradora',
    email: 'admin@demo.waver',
    name: 'Laura (administradora)',
    legacyEmail: 'admin@demo.turnok',
  },
  {
    role: 'Empleada',
    email: 'empleado@demo.waver',
    name: 'Ana (empleada)',
    legacyEmail: 'empleado@demo.turnok',
  },
] as const;
/** Quien reservó los turnos de ejemplo: un cliente sin cuenta (reserva sin entrar). */
export const demoCustomer = {
  name: 'Carlos Gómez',
  email: 'carlos@example.com',
  phone: '+54 11 5555-0102',
} as const;
/** Cuenta del cliente de la demo de antes (hasta el Hito 31): el seed la borra. */
export const legacyDemoCustomerEmail = 'cliente@demo.turnok';

/**
 * Invitaciones (portada con permiso): el bot de `/probar` y crear cuenta piden un código que da el
 * dueño del portafolio (`pnpm --filter @waver/api demo:invite`). La demo sin bot sigue abierta.
 */
export const demoInviteKinds = ['bot', 'signup'] as const;
export type DemoInviteKind = (typeof demoInviteKinds)[number];

/** Forma guardada del código: mayúsculas, sin espacios ni guiones (`WV-AB12-…` = `WVAB12…`). */
export function normalizeDemoCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const demoAccessRequestSchema = z.object({
  code: z.string().trim().min(1).max(64),
  /** `bot` (por defecto) comprueba un código de `/probar`; `signup`, uno de crear cuenta. */
  kind: z.enum(demoInviteKinds).default('bot'),
});
export type DemoAccessRequest = z.infer<typeof demoAccessRequestSchema>;

export const demoAccessResponseSchema = z.object({
  /** A quién se le dio el código (para saludar). */
  label: z.string(),
  expiresAt: z.string(),
  /** Mensajes al bot (o cuentas, en un código de crear cuenta) que le quedan. */
  remaining: z.number().int(),
  /** Solo en códigos de crear cuenta: el rol del negocio de ejemplo (null = cuenta libre). */
  role: memberRoleSchema.nullable().optional(),
});
export type DemoAccessResponse = z.infer<typeof demoAccessResponseSchema>;

/** Cabecera con el código de invitación en cada mensaje al bot (`POST /demo/chat`). */
export const DEMO_CODE_HEADER = 'X-Demo-Code';

/** Botones del bot: los resuelve el backend sin la IA (`<acción>:<turno>` o `no`). */
export const botChoiceSchema = z
  .string()
  .regex(/^((reservar|cancelar|cambiar|mantener):\d{1,3}|no)$/);

/** Un mensaje al bot de `/probar`: la pestaña (sessionStorage) y el texto o el botón tocado. */
export const demoChatRequestSchema = z
  .object({
    sessionId: z.uuid(),
    text: z.string().trim().min(1).max(1000).optional(),
    choice: botChoiceSchema.optional(),
    /** Devuelve la traza y el uso de la IA (diagnóstico; sin datos personales). */
    trace: z.boolean().optional(),
  })
  .refine((r) => (r.text === undefined) !== (r.choice === undefined), {
    message: 'Mandá un texto o un botón',
  });
export type DemoChatRequest = z.infer<typeof demoChatRequestSchema>;

export const botButtonSchema = z.object({ id: z.string(), title: z.string() });

export const demoChatResponseSchema = z.object({
  reply: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), body: z.string() }),
    z.object({ kind: z.literal('buttons'), body: z.string(), buttons: z.array(botButtonSchema) }),
  ]),
  /** Mensajes que le quedan a esta conversación. */
  remaining: z.number().int(),
  /** Solo con `trace: true`: pasos con ms acumulados (herramientas, vueltas de la IA). */
  trace: z
    .array(z.object({ step: z.string(), ms: z.number(), detail: z.string().optional() }))
    .optional(),
  usage: z
    .object({
      model: z.string(),
      rounds: z.number().int(),
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      costUsd: z.number(),
      ms: z.number(),
    })
    .optional(),
});
export type DemoChatResponse = z.infer<typeof demoChatResponseSchema>;

/** `GET /demo/business-view?sessionId=…`: la agenda de la demo que ve el negocio. */
export const demoBusinessViewQuerySchema = z.object({ sessionId: z.uuid() });

export const demoBusinessViewSchema = z.object({
  timezone: z.string(),
  bookings: z.array(
    z.object({
      startsAt: z.string(),
      endsAt: z.string(),
      service: z.string(),
      resource: z.string(),
      /** Nombre de pila e inicial: nunca el mail ni el teléfono. */
      customer: z.string(),
      status: bookingStatusSchema,
      /** Número del turno en esta conversación, si lo reservó el bot acá. */
      chatTurn: z.number().int().nullable(),
      /** Lo último que hizo el chat con el turno (para resaltarlo). */
      chatAction: z.enum(['BOOKED', 'CANCELLED', 'RESCHEDULED']).nullable(),
      /** Es el último turno que tocó el chat. */
      chatLatest: z.boolean(),
    }),
  ),
});
export type DemoBusinessView = z.infer<typeof demoBusinessViewSchema>;
