import type { Mail } from '../notifications/mail.ts';

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => htmlEntities[char] ?? char);

const IGNORE_FOOTER = 'Si no fuiste vos, ignorá este mail.';

function layout(
  title: string,
  paragraphs: string[],
  link: { href: string; label: string } | null,
  footer = IGNORE_FOOTER,
) {
  const body = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
  return `<!doctype html>
<html lang="es"><body style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;padding:24px">
<h1 style="font-size:20px">${escapeHtml(title)}</h1>
${body}
${link ? `<p><a href="${escapeHtml(link.href)}" style="display:inline-block;padding:10px 16px;background:#1677ff;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(link.label)}</a></p>\n` : ''}<p style="color:#888;font-size:12px">${escapeHtml(footer)}</p>
</body></html>`;
}

export function verifyEmailMail(to: string, name: string, link: string): Mail {
  const lines = [
    `Hola, ${name}.`,
    'Confirmá tu mail para poder reservar turnos y crear tu negocio.',
  ];
  return {
    to,
    subject: 'Confirmá tu mail en Waver',
    text: `${lines.join('\n\n')}\n\nAbrí este enlace (vence en 24 horas):\n${link}\n\nSi no fuiste vos, ignorá este mail.`,
    html: layout('Confirmá tu mail', [...lines, 'El enlace vence en 24 horas.'], {
      href: link,
      label: 'Confirmar mail',
    }),
  };
}

export function resetPasswordMail(to: string, name: string, link: string): Mail {
  const lines = [`Hola, ${name}.`, 'Pediste cambiar tu contraseña de Waver.'];
  return {
    to,
    subject: 'Cambiá tu contraseña de Waver',
    text: `${lines.join('\n\n')}\n\nAbrí este enlace (vence en 15 minutos y sirve una sola vez):\n${link}\n\nSi no fuiste vos, ignorá este mail: tu contraseña sigue igual.`,
    html: layout(
      'Cambiá tu contraseña',
      [...lines, 'El enlace vence en 15 minutos y sirve una sola vez.'],
      {
        href: link,
        label: 'Elegir una contraseña nueva',
      },
    ),
  };
}

/** Alguien intentó crear otra cuenta con este mail (la API responde igual que a uno nuevo). */
export function alreadyRegisteredMail(
  to: string,
  name: string,
  links: { login: string; reset: string },
): Mail {
  const lines = [
    `Hola, ${name}.`,
    'Alguien intentó crear una cuenta de Waver con este mail, pero ya tenés una.',
    `Si fuiste vos, entrá con tu contraseña. Si no la recordás, podés elegir otra: ${links.reset}`,
  ];
  return {
    to,
    subject: 'Ya tenés cuenta en Waver',
    text: `${lines.join('\n\n')}\n\nPara entrar:\n${links.login}\n\nSi no fuiste vos, ignorá este mail: tu cuenta sigue igual.`,
    html: layout('Ya tenés cuenta', lines, { href: links.login, label: 'Entrar' }),
  };
}

/**
 * Código del segundo factor por mail. El código va en el cuerpo y no en el asunto (el asunto se ve
 * en la notificación del celular bloqueado); sin enlaces, para que nadie aprenda a seguirlos.
 */
export function mfaEmailCodeMail(
  to: string,
  name: string,
  code: string,
  purpose: 'login' | 'setup',
): Mail {
  const lines = [
    `Hola, ${name}.`,
    purpose === 'login'
      ? 'Tu código para entrar a Waver es:'
      : 'Tu código para confirmar el cambio en tu cuenta de Waver es:',
    code,
    'Vence en 10 minutos y sirve una sola vez. No se lo pases a nadie: Waver nunca te lo va a pedir.',
  ];
  const footer =
    purpose === 'login'
      ? 'Si no fuiste vos, alguien tiene tu contraseña: cambiala desde «¿Olvidaste tu contraseña?».'
      : IGNORE_FOOTER;
  return {
    to,
    subject: purpose === 'login' ? 'Código para entrar a Waver' : 'Código para tu cuenta de Waver',
    text: `${lines.join('\n\n')}\n\n${footer}`,
    html: layout('Tu código de Waver', lines, null, footer).replace(
      `<p>${code}</p>`,
      `<p style="font-size:28px;font-weight:600;letter-spacing:6px">${code}</p>`,
    ),
  };
}

export type MfaMethod = 'totp' | 'email';

export type SecurityEvent =
  | { kind: 'new_login'; at: Date; device: string; ip: string }
  | { kind: 'mfa_enabled'; method?: MfaMethod | undefined }
  | { kind: 'mfa_method_changed'; method: MfaMethod }
  | { kind: 'mfa_disabled' }
  | { kind: 'recovery_code_used'; left: number }
  | { kind: 'recovery_codes_regenerated' };

const NOT_YOU =
  'Si no fuiste vos, cambiá tu contraseña ya mismo desde «¿Olvidaste tu contraseña?» y revisá el segundo factor en Mi cuenta.';

function securityText(event: SecurityEvent): { subject: string; title: string; lines: string[] } {
  switch (event.kind) {
    case 'new_login':
      return {
        subject: 'Nuevo inicio de sesión en Waver',
        title: 'Entraron a tu cuenta desde un lugar nuevo',
        lines: [
          'Se inició sesión en tu cuenta desde un dispositivo o una red que no habíamos visto.',
          `Cuándo: ${event.at.toISOString().replace('T', ' ').slice(0, 16)} (UTC)`,
          `Dispositivo: ${event.device}`,
          `IP: ${event.ip}`,
        ],
      };
    case 'mfa_enabled':
      return {
        subject: 'Activaste el segundo factor en Waver',
        title: 'Segundo factor activado',
        lines: [
          event.method === 'email'
            ? 'Desde ahora, para entrar te vamos a mandar un código a este mail.'
            : 'Desde ahora, para entrar te vamos a pedir el código de tu app autenticadora.',
          'Cerramos las demás sesiones abiertas de tu cuenta.',
        ],
      };
    case 'mfa_method_changed':
      return {
        subject: 'Cambiaste el segundo factor en Waver',
        title: 'Segundo factor cambiado',
        lines: [
          event.method === 'email'
            ? 'Desde ahora, para entrar te vamos a mandar un código a este mail (la app autenticadora ya no sirve).'
            : 'Desde ahora, para entrar te vamos a pedir el código de tu app autenticadora (ya no te mandamos códigos por mail).',
          'Tus códigos de recuperación anteriores ya no sirven y cerramos las demás sesiones abiertas.',
        ],
      };
    case 'mfa_disabled':
      return {
        subject: 'Desactivaste el segundo factor en Waver',
        title: 'Segundo factor desactivado',
        lines: ['Para entrar ya no se pide un código además de la contraseña.'],
      };
    case 'recovery_code_used':
      return {
        subject: 'Se usó un código de recuperación de Waver',
        title: 'Se usó un código de recuperación',
        lines: [
          'Alguien entró a tu cuenta con uno de tus códigos de recuperación (ya no sirve más).',
          `Te quedan ${event.left}. Si te quedan pocos, generá códigos nuevos en Mi cuenta.`,
        ],
      };
    case 'recovery_codes_regenerated':
      return {
        subject: 'Generaste códigos de recuperación nuevos en Waver',
        title: 'Códigos de recuperación nuevos',
        lines: ['Los códigos anteriores ya no sirven.'],
      };
  }
}

/** Avisos de seguridad de la cuenta: siempre se mandan (no se pueden apagar). */
export function securityMail(
  to: string,
  name: string,
  event: SecurityEvent,
  links: { account: string },
): Mail {
  const { subject, title, lines } = securityText(event);
  const all = [`Hola, ${name}.`, ...lines];
  return {
    to,
    subject,
    text: `${all.join('\n\n')}\n\n${NOT_YOU}\n\nTu cuenta:\n${links.account}`,
    html: layout(title, all, { href: links.account, label: 'Ir a Mi cuenta' }, NOT_YOU),
  };
}
