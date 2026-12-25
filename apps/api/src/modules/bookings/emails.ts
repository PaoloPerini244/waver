import { escapeHtml } from '../businesses/emails.ts';
import type { Mail } from '../notifications/mail.ts';

export type BookingMailKind =
  | 'confirmed'
  | 'pending_payment'
  | 'cancelled'
  | 'rescheduled'
  | 'payment_rejected'
  | 'expired'
  | 'reminder';

export interface BookingMailData {
  to: string;
  customerName: string;
  businessName: string;
  serviceName: string;
  resourceName: string;
  /** Fecha y hora ya escritas en la zona del negocio («lunes 7 de diciembre, 09:00»). */
  when: string;
  address: string | null;
  amountDue: string | null;
  paymentDue: string | null;
  /** Motivo del rechazo del comprobante. */
  reason?: string | null;
  link: string;
}

const subjects: Record<BookingMailKind, (d: BookingMailData) => string> = {
  confirmed: (d) => `Turno confirmado en ${d.businessName}`,
  pending_payment: (d) => `Reservaste un turno en ${d.businessName}: falta la seña`,
  cancelled: (d) => `Turno cancelado en ${d.businessName}`,
  rescheduled: (d) => `Cambió tu turno en ${d.businessName}`,
  payment_rejected: (d) => `${d.businessName} rechazó tu comprobante`,
  expired: (d) => `Se venció tu reserva en ${d.businessName}`,
  reminder: (d) => `Recordatorio: tu turno en ${d.businessName}`,
};

const intros: Record<BookingMailKind, (d: BookingMailData) => string> = {
  confirmed: (d) => `${d.customerName}, tu turno en ${d.businessName} está confirmado.`,
  pending_payment: (d) =>
    `${d.customerName}, reservaste un turno en ${d.businessName}. Para confirmarlo, transferí ${d.amountDue ?? 'la seña'} y subí el comprobante antes de ${d.paymentDue ?? 'que venza'}.`,
  cancelled: (d) => `${d.customerName}, tu turno en ${d.businessName} se canceló.`,
  rescheduled: (d) => `${d.customerName}, tu turno en ${d.businessName} cambió de fecha u horario.`,
  payment_rejected: (d) =>
    `${d.customerName}, ${d.businessName} rechazó el comprobante y el turno se canceló.${d.reason ? ` Motivo: ${d.reason}` : ''}`,
  expired: (d) =>
    `${d.customerName}, no llegó el comprobante a tiempo y el horario se liberó. Si todavía lo querés, reservá de nuevo.`,
  reminder: (d) =>
    `${d.customerName}, te esperamos en ${d.businessName}. Si no podés ir, cancelá el turno desde el enlace para liberar el horario.`,
};

/** Mails de confirmación, recordatorio, cancelación y reprogramación (D7: avisos solo por mail). */
export function bookingMail(kind: BookingMailKind, d: BookingMailData): Mail {
  const details = [
    `Servicio: ${d.serviceName}`,
    `Con: ${d.resourceName}`,
    `Cuándo: ${d.when}`,
    ...(d.address ? [`Dónde: ${d.address}`] : []),
  ];
  const closed = kind === 'cancelled' || kind === 'payment_rejected' || kind === 'expired';
  const action = closed ? 'Ver el turno' : 'Ver, cancelar o agregar al calendario';
  return {
    to: d.to,
    subject: subjects[kind](d),
    text: `${intros[kind](d)}\n\n${details.join('\n')}\n\n${action}: ${d.link}\n`,
    html: `<!doctype html>
<html lang="es"><body style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;padding:24px">
<h1 style="font-size:20px">${escapeHtml(subjects[kind](d))}</h1>
<p>${escapeHtml(intros[kind](d))}</p>
<ul>${details.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>
<p><a href="${escapeHtml(d.link)}" style="display:inline-block;padding:10px 16px;background:#1677ff;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(action)}</a></p>
</body></html>`,
  };
}
