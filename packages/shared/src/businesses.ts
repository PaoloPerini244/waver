import { z } from 'zod';
import { memberRoleSchema } from './accounts.ts';

/** Palabras que no pueden ser el enlace de un negocio (rutas propias de la app). */
export const reservedSlugs = [
  'api',
  'admin',
  'app',
  'login',
  'logout',
  'demo',
  'registro',
  'ingresar',
  'cuenta',
  'panel',
  'negocio',
  'negocios',
  'invitacion',
  'invitaciones',
  'verificar-mail',
  'recuperar-clave',
  'restablecer-clave',
  'turnos',
  'mis-turnos',
  'ayuda',
  'soporte',
  'precios',
  'terminos',
  'privacidad',
  'plataforma',
  'probar',
  'static',
  'assets',
  'public',
  'health',
  'www',
  'mail',
  'turnok',
  'waver',
  'entrar',
] as const;

const text = (max: number) => z.string().trim().max(max, `Hasta ${max} caracteres`);
const optionalText = (max: number) =>
  text(max)
    .transform((value) => (value === '' ? null : value))
    .nullable();

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/,
    'De 3 a 40 letras sin acentos, números o guiones (sin guion al principio ni al final)',
  )
  .refine(
    (slug) => !(reservedSlugs as readonly string[]).includes(slug),
    'Ese enlace está reservado',
  );

export const timezoneSchema = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Zona horaria inválida');

const businessName = text(80).min(1, 'Ingresá el nombre');

export const createBusinessInputSchema = z.object({
  name: businessName,
  slug: slugSchema,
  timezone: timezoneSchema.default('America/Argentina/Buenos_Aires'),
});
export type CreateBusinessInput = z.input<typeof createBusinessInputSchema>;

export const updateBusinessInputSchema = z
  .object({
    name: businessName,
    slug: slugSchema,
    timezone: timezoneSchema,
    description: optionalText(1000),
    address: optionalText(200),
    phone: optionalText(30),
    bookingInfoText: optionalText(2000),
    infoText: optionalText(20000),
  })
  .partial();
export type UpdateBusinessInput = z.input<typeof updateBusinessInputSchema>;

export const businessSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  timezone: z.string(),
  currency: z.string(),
  bookingInfoText: z.string().nullable(),
  /** Información para el chat (políticas, preguntas frecuentes): solo panel y bot. */
  infoText: z.string().nullable(),
  photoUrl: z.string().nullable(),
});
export type Business = z.infer<typeof businessSchema>;

/** `GET /businesses/:id`: el negocio y el rol de quien lo mira. */
export const businessDetailSchema = z.object({
  business: businessSchema,
  role: memberRoleSchema,
  resourceId: z.string().nullable(),
});
export type BusinessDetail = z.infer<typeof businessDetailSchema>;

// Reglas de reserva y cobro (business_settings).
export const paymentModeSchema = z.enum(['NONE', 'DEPOSIT', 'FULL']);
export const depositKindSchema = z.enum(['AMOUNT', 'PERCENT']);

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const settingsSchema = z.object({
  minNoticeMinutes: int(0, 43200),
  maxAdvanceDays: int(1, 365),
  slotIntervalMinutes: int(5, 240),
  cancelMinHours: int(0, 720),
  maxActiveBookingsPerCustomer: int(1, 50),
  paymentMode: paymentModeSchema,
  depositKind: depositKindSchema.nullable(),
  depositValue: z.number().int().positive().nullable(),
  depositPolicyText: optionalText(1000),
  paymentWindowMinutes: int(15, 1440),
  transferAlias: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.-]{6,20}$/, 'Alias de 6 a 20 letras, números, puntos o guiones')
    .nullable(),
  transferCbu: z
    .string()
    .trim()
    .regex(/^\d{22}$/, 'El CBU/CVU tiene 22 números')
    .nullable(),
  transferHolder: optionalText(80),
});
export type Settings = z.infer<typeof settingsSchema>;

/** Coherencia del cobro: la misma regla que el CHECK de la base, con mensajes claros. */
export function settingsProblems(s: Settings): { path: string[]; message: string }[] {
  const problems: { path: string[]; message: string }[] = [];
  if (s.paymentMode === 'DEPOSIT') {
    if (!s.depositKind)
      problems.push({ path: ['depositKind'], message: 'Elegí monto o porcentaje' });
    if (!s.depositValue)
      problems.push({ path: ['depositValue'], message: 'Ingresá el valor de la seña' });
    if (s.depositKind === 'PERCENT' && s.depositValue && s.depositValue > 100) {
      problems.push({ path: ['depositValue'], message: 'El porcentaje va de 1 a 100' });
    }
  }
  if (s.paymentMode !== 'NONE') {
    if (!s.transferAlias && !s.transferCbu) {
      problems.push({ path: ['transferAlias'], message: 'Ingresá el alias o el CBU/CVU' });
    }
    if (!s.transferHolder)
      problems.push({ path: ['transferHolder'], message: 'Ingresá el titular' });
  }
  return problems;
}

export const updateSettingsInputSchema = settingsSchema.partial();
export type UpdateSettingsInput = z.input<typeof updateSettingsInputSchema>;

// Catálogo.
const minutes = (max: number) => z.number().int().min(0).max(max);

export const serviceInputSchema = z.object({
  name: text(80).min(1, 'Ingresá el nombre'),
  description: optionalText(500).default(null),
  durationMinutes: z.number().int().min(1).max(720),
  bufferBeforeMinutes: minutes(240).default(0),
  bufferAfterMinutes: minutes(240).default(0),
  priceCents: z.number().int().min(0).max(1_000_000_000).default(0),
  position: z.number().int().min(0).max(10_000).default(0),
});
export type ServiceInput = z.input<typeof serviceInputSchema>;
// Sin los valores por defecto: `.partial()` los conserva y un cambio parcial pisaría lo que no vino.
export const updateServiceInputSchema = z
  .object({
    name: serviceInputSchema.shape.name,
    description: optionalText(500),
    durationMinutes: serviceInputSchema.shape.durationMinutes,
    bufferBeforeMinutes: minutes(240),
    bufferAfterMinutes: minutes(240),
    priceCents: serviceInputSchema.shape.priceCents.unwrap(),
    position: serviceInputSchema.shape.position.unwrap(),
  })
  .partial();

export const serviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.number(),
  bufferBeforeMinutes: z.number(),
  bufferAfterMinutes: z.number(),
  priceCents: z.number(),
  position: z.number(),
  archivedAt: z.string().nullable(),
});
export type Service = z.infer<typeof serviceSchema>;

export const resourceInputSchema = z.object({
  name: text(80).min(1, 'Ingresá el nombre'),
  position: z.number().int().min(0).max(10_000).default(0),
});
export type ResourceInput = z.input<typeof resourceInputSchema>;
export const updateResourceInputSchema = z
  .object({
    name: resourceInputSchema.shape.name,
    position: resourceInputSchema.shape.position.unwrap(),
  })
  .partial();

export const resourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  position: z.number(),
  archivedAt: z.string().nullable(),
  serviceIds: z.array(z.string()),
});
export type Resource = z.infer<typeof resourceSchema>;

export const resourceServicesInputSchema = z.object({
  serviceIds: z.array(z.uuid()).max(200),
});

export const customFieldTypeSchema = z.enum(['TEXT', 'NUMBER', 'SELECT', 'DATE']);

export const customFieldInputSchema = z
  .object({
    label: text(80).min(1, 'Ingresá la pregunta'),
    type: customFieldTypeSchema,
    options: z.array(text(80).min(1)).min(1).max(50).nullable().default(null),
    required: z.boolean().default(false),
    position: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((f) => (f.type === 'SELECT') === (f.options !== null), {
    path: ['options'],
    message: 'Las opciones van solo en las preguntas de tipo lista, y ahí son obligatorias',
  });
export type CustomFieldInput = z.input<typeof customFieldInputSchema>;
export const updateCustomFieldInputSchema = z
  .object({
    label: text(80).min(1),
    options: z.array(text(80).min(1)).min(1).max(50),
    required: z.boolean(),
    position: z.number().int().min(0).max(10_000),
  })
  .partial();

export const customFieldSchema = z.object({
  id: z.string(),
  label: z.string(),
  type: customFieldTypeSchema,
  options: z.array(z.string()).nullable(),
  required: z.boolean(),
  position: z.number(),
  archivedAt: z.string().nullable(),
});
export type CustomField = z.infer<typeof customFieldSchema>;

// Disponibilidad: horario semanal con varios tramos por día (0 = domingo).
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora en formato HH:MM');

export const availabilityRuleSchema = z
  .object({ weekday: z.number().int().min(0).max(6), startTime: timeOfDay, endTime: timeOfDay })
  .refine((r) => r.startTime < r.endTime, {
    path: ['endTime'],
    message: 'El fin tiene que ser después del inicio (lo que cruza medianoche va en dos tramos)',
  });
export type AvailabilityRule = z.infer<typeof availabilityRuleSchema>;

export const weeklyAvailabilitySchema = z
  .object({ rules: z.array(availabilityRuleSchema).max(70) })
  .superRefine(({ rules }, ctx) => {
    const sorted = [...rules].sort(
      (a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime),
    );
    for (const [i, cur] of sorted.entries()) {
      const prev = sorted[i - 1];
      if (prev && prev.weekday === cur.weekday && cur.startTime < prev.endTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['rules'],
          message: 'Hay tramos que se pisan el mismo día',
        });
        return;
      }
    }
  });
export type WeeklyAvailability = z.infer<typeof weeklyAvailabilitySchema>;

export const timeOffInputSchema = z
  .object({
    resourceId: z.uuid().nullable(),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    reason: optionalText(200).default(null),
  })
  .refine((t) => new Date(t.startsAt) < new Date(t.endsAt), {
    path: ['endsAt'],
    message: 'El fin tiene que ser después del inicio',
  });
export type TimeOffInput = z.input<typeof timeOffInputSchema>;

export const timeOffSchema = z.object({
  id: z.string(),
  resourceId: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  reason: z.string().nullable(),
});
export type TimeOff = z.infer<typeof timeOffSchema>;

// Miembros e invitaciones.
export const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: memberRoleSchema,
  resourceId: z.string().nullable(),
  archivedAt: z.string().nullable(),
});
export type Member = z.infer<typeof memberSchema>;

export const updateMemberInputSchema = z
  .object({ role: memberRoleSchema, resourceId: z.uuid().nullable() })
  .partial();

export const invitationInputSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Mail inválido')),
  role: memberRoleSchema,
  resourceId: z.uuid().nullable().default(null),
});
export type InvitationInput = z.input<typeof invitationInputSchema>;

export const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: memberRoleSchema,
  resourceId: z.string().nullable(),
  expiresAt: z.string(),
});
export type Invitation = z.infer<typeof invitationSchema>;

export const acceptInvitationInputSchema = z.object({ token: z.string().min(1).max(100) });

// Foto de perfil del negocio (subida directa al almacenamiento con URL prefirmada).
export const photoContentTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

export const photoUploadInputSchema = z.object({
  contentType: z.enum(photoContentTypes),
  sizeBytes: z.number().int().positive().max(PHOTO_MAX_BYTES, 'La foto puede pesar hasta 2 MB'),
});
export const photoUploadSchema = z.object({
  fileId: z.string(),
  uploadUrl: z.string(),
  headers: z.record(z.string(), z.string()),
});
export type PhotoUpload = z.infer<typeof photoUploadSchema>;
export const confirmPhotoInputSchema = z.object({ fileId: z.uuid() });

/** `GET /public/businesses/:slug`: lo que ve quien entra al enlace del negocio. */
export const publicBusinessSchema = z.object({
  business: businessSchema.omit({ id: true, infoText: true }),
  services: z.array(serviceSchema.omit({ archivedAt: true, position: true })),
  resources: z.array(resourceSchema.pick({ id: true, name: true, serviceIds: true })),
  customFields: z.array(customFieldSchema.omit({ archivedAt: true, position: true })),
});
export type PublicBusiness = z.infer<typeof publicBusinessSchema>;
