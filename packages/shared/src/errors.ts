import { z } from 'zod';

export const errorCodes = [
  'VALIDATION_ERROR',
  'BAD_REQUEST',
  'UNAUTHENTICATED',
  // Un administrador sin segundo factor: tiene que activarlo antes de usar el panel.
  'MFA_REQUIRED',
  // El panel de la plataforma solo acepta la app autenticadora (no el código por mail).
  'MFA_APP_REQUIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'NOT_READY',
  'EMAIL_NOT_VERIFIED',
  'SLUG_TAKEN',
  'HAS_FUTURE_BOOKINGS',
  'LAST_ADMIN',
  'SLOT_TAKEN',
  'OUTSIDE_BOOKING_WINDOW',
  'CUSTOMER_BLOCKED',
  'BOOKING_LIMIT_REACHED',
  'INVALID_TRANSITION',
  'STALE_VERSION',
  'CANCEL_TOO_LATE',
  'RESCHEDULE_TOO_LATE',
  'IDEMPOTENCY_MISMATCH',
  'PAYMENT_EXPIRED',
  'RECEIPT_ALREADY_SENT',
  'DEMO_CODE_REQUIRED',
  'DEMO_CODE_INVALID',
  'DEMO_CODE_EXPIRED',
  'DEMO_CODE_REVOKED',
  'DEMO_CODE_EXHAUSTED',
  'INTERNAL_ERROR',
] as const;

export const errorCodeSchema = z.enum(errorCodes);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Forma única de todos los errores de la API (ver 🔗 API › Reglas generales). */
export const errorResponseSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
