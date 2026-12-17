import { z } from 'zod';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'El mail es demasiado largo')
  .pipe(z.email('Ingresá un mail válido'));

export const passwordSchema = z
  .string()
  .min(10, 'La contraseña tiene que tener 10 caracteres o más')
  .max(128, 'La contraseña puede tener hasta 128 caracteres');

export const nameSchema = z
  .string()
  .trim()
  .min(1, 'Ingresá tu nombre')
  .max(80, 'El nombre puede tener hasta 80 caracteres');

export const phoneSchema = z
  .string()
  .trim()
  .max(30, 'El teléfono puede tener hasta 30 caracteres')
  .regex(/^[+\d\s()-]*$/, 'Usá solo números, espacios, +, - y paréntesis')
  .transform((value) => (value === '' ? null : value));

/** Token de un enlace de mail (aleatorio, en base64url). */
export const linkTokenSchema = z.string().min(20).max(200);

export const registerInputSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  /** Código de invitación para crear cuenta (`demo:invite --signup`). */
  inviteCode: z.string().trim().max(64).optional(),
  /** Quien viene de una invitación del equipo (`/invitacion?token=…`) no necesita código. */
  invitationToken: z.string().trim().max(200).optional(),
});
export type RegisterInput = z.input<typeof registerInputSchema>;

export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Ingresá tu contraseña').max(128),
});
export type LoginInput = z.input<typeof loginInputSchema>;

export const forgotPasswordInputSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.input<typeof forgotPasswordInputSchema>;

/** Reenvío del mail de confirmación sin sesión. */
export const resendVerificationInputSchema = z.object({ email: emailSchema });
export type ResendVerificationInput = z.input<typeof resendVerificationInputSchema>;

export const resetPasswordInputSchema = z.object({
  token: linkTokenSchema,
  password: passwordSchema,
});
export type ResetPasswordInput = z.input<typeof resetPasswordInputSchema>;

export const verifyEmailInputSchema = z.object({ token: linkTokenSchema });
export type VerifyEmailInput = z.input<typeof verifyEmailInputSchema>;

export const updateMeInputSchema = z
  .object({ name: nameSchema, phone: phoneSchema.nullable() })
  .partial();
export type UpdateMeInput = z.input<typeof updateMeInputSchema>;

/** Código de 6 dígitos de la app autenticadora. */
export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Ingresá los 6 dígitos de tu app');

/** Segundo paso del login: el código de la app o un código de recuperación (`XXXXX-XXXXX`). */
export const loginMfaInputSchema = z.object({
  code: z.string().trim().min(6, 'Ingresá el código').max(20, 'El código es demasiado largo'),
});
export type LoginMfaInput = z.input<typeof loginMfaInputSchema>;

/** Cómo se pide el segundo factor: app autenticadora (recomendado) o código por mail. */
export const mfaMethodSchema = z.enum(['totp', 'email']);
export type MfaMethod = z.infer<typeof mfaMethodSchema>;

/**
 * Respuesta del login cuando la cuenta tiene segundo factor: falta el código. Con `email`, el
 * código ya salió para el mail de la cuenta.
 */
export const mfaChallengeSchema = z.object({
  mfaRequired: z.literal(true),
  method: mfaMethodSchema,
});
export type MfaChallenge = z.infer<typeof mfaChallengeSchema>;

/** Activar el segundo factor pide la contraseña (si no, una sesión robada lo usaría para dejar afuera al dueño). */
export const mfaSetupInputSchema = z.object({ password: z.string().min(1).max(200) });
export type MfaSetupInput = z.input<typeof mfaSetupInputSchema>;

export const mfaSetupSchema = z.object({ secret: z.string(), uri: z.string() });
export type MfaSetup = z.infer<typeof mfaSetupSchema>;

export const mfaCodeInputSchema = z.object({ code: totpCodeSchema });
export type MfaCodeInput = z.input<typeof mfaCodeInputSchema>;

export const mfaDisableInputSchema = z.object({
  password: z.string().min(1).max(200),
  code: totpCodeSchema,
});
export type MfaDisableInput = z.input<typeof mfaDisableInputSchema>;

/** Códigos de recuperación: se muestran una sola vez. */
export const recoveryCodesSchema = z.object({ recoveryCodes: z.array(z.string()) });

export const mfaStatusSchema = z.object({
  enabled: z.boolean(),
  method: mfaMethodSchema.nullable(),
  /** Falso para quien administra la plataforma: ahí solo vale la app. */
  emailAllowed: z.boolean(),
  /** Administra un negocio: no lo puede desactivar. */
  required: z.boolean(),
  recoveryCodesLeft: z.number().int(),
});
export type MfaStatus = z.infer<typeof mfaStatusSchema>;

/** Borrar la cuenta pide la contraseña de nuevo. */
export const deleteMeInputSchema = z.object({ password: z.string().min(1).max(200) });
export type DeleteMeInput = z.input<typeof deleteMeInputSchema>;

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  emailVerified: z.boolean(),
  /** Con cualquiera de los dos métodos. */
  mfaEnabled: z.boolean(),
  mfaMethod: mfaMethodSchema.nullable(),
});
export type User = z.infer<typeof userSchema>;

export const memberRoleSchema = z.enum(['ADMIN', 'STAFF']);
export type MemberRole = z.infer<typeof memberRoleSchema>;

/** Negocio en el que la persona es miembro, con su rol. */
export const membershipSchema = z.object({
  businessId: z.string(),
  name: z.string(),
  slug: z.string(),
  role: memberRoleSchema,
});
export type Membership = z.infer<typeof membershipSchema>;

/** Respuesta de `GET /me` (y de registro y login): la persona y sus negocios. */
export const meSchema = z.object({
  user: userSchema,
  businesses: z.array(membershipSchema),
  /** Solo viene (en true) para quien está en `PLATFORM_ADMINS`: al resto no se le nombra el panel. */
  platformAdmin: z.literal(true).optional(),
});
export type Me = z.infer<typeof meSchema>;
