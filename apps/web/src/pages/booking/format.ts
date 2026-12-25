import type { Booking, BookingStatus } from '@waver/shared';

/**
 * Las fechas de la API vienen con la zona del negocio (`2026-12-07T10:00:00-03:00`):
 * la hora y el día se leen tal cual, sin pasarlos por la zona del navegador.
 */
export const timeOf = (iso: string) => iso.slice(11, 16);
export const dateOf = (iso: string) => iso.slice(0, 10);

/** «lunes 7 de diciembre» de una fecha local `YYYY-MM-DD`. */
export function dayLabel(date: string) {
  return new Intl.DateTimeFormat('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

export const whenLabel = (iso: string) => `${dayLabel(dateOf(iso))}, ${timeOf(iso)} h`;

/** Hoy en la zona del negocio, como `YYYY-MM-DD`. */
export function todayIn(timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
}

export const statusLabels: Record<BookingStatus, { text: string; color: string }> = {
  PENDING_PAYMENT: { text: 'Falta la seña', color: 'gold' },
  CONFIRMED: { text: 'Confirmado', color: 'green' },
  COMPLETED: { text: 'Atendido', color: 'blue' },
  NO_SHOW: { text: 'No vino', color: 'red' },
  CANCELLED: { text: 'Cancelado', color: 'default' },
  EXPIRED: { text: 'Vencido', color: 'default' },
};

/** Etiqueta del turno: si falta la seña pero ya subieron el comprobante, lo dice. */
export function statusOf(booking: Pick<Booking, 'status' | 'receipt'>) {
  if (booking.status === 'PENDING_PAYMENT' && booking.receipt?.status === 'PENDING_REVIEW') {
    return { text: 'Comprobante en revisión', color: 'blue' };
  }
  return statusLabels[booking.status];
}
