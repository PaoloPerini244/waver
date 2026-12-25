import type { Mail } from '../notifications/mail.ts';

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => htmlEntities[char] ?? char);

export function invitationMail(
  to: string,
  businessName: string,
  role: 'admin' | 'staff',
  link: string,
): Mail {
  const roleText = role === 'admin' ? 'administrador' : 'empleado';
  const lines = [
    `Te invitaron a sumarte a ${businessName} en Waver como ${roleText}.`,
    'Entrá con tu cuenta (o creala con este mismo mail) y aceptá la invitación. El enlace vence en 7 días.',
  ];
  return {
    to,
    subject: `Invitación a ${businessName} en Waver`,
    text: `${lines.join('\n\n')}\n\n${link}\n`,
    html: `<!doctype html>
<html lang="es"><body style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;padding:24px">
<h1 style="font-size:20px">Invitación a ${escapeHtml(businessName)}</h1>
${lines.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n')}
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;background:#1677ff;color:#fff;border-radius:6px;text-decoration:none">Ver la invitación</a></p>
<p style="color:#888;font-size:12px">Si no esperabas esta invitación, ignorá este mail.</p>
</body></html>`,
  };
}
