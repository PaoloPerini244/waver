import type { BookingStatus } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';

export type BookingAction = 'approve_payment' | 'expire' | 'cancel' | 'complete' | 'no_show';

/**
 * Las únicas transiciones permitidas (ver 🗄️ Base de datos › Turnos: estados);
 * cualquier otra se rechaza con `409 INVALID_TRANSITION`.
 */
const transitions: Record<BookingAction, Partial<Record<BookingStatus, BookingStatus>>> = {
  approve_payment: { pending_payment: 'confirmed' },
  expire: { pending_payment: 'expired' },
  cancel: { pending_payment: 'cancelled', confirmed: 'cancelled' },
  complete: { confirmed: 'completed' },
  no_show: { confirmed: 'no_show', completed: 'no_show' },
};

/** Solo estos estados ocupan el horario (y se pueden reprogramar). */
export const activeStatuses: readonly BookingStatus[] = ['pending_payment', 'confirmed'];

export function nextStatus(current: BookingStatus, action: BookingAction): BookingStatus {
  const next = transitions[action][current];
  if (!next) {
    throw new AppError(409, 'INVALID_TRANSITION', 'Ese turno ya no admite este cambio');
  }
  return next;
}
