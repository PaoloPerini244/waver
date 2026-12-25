import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import type { Config } from '../../config.ts';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Interfaz única para mandar mails: cambiar de proveedor es cambiar variables. */
export interface MailSender {
  send(mail: Mail): Promise<void>;
}

type MailConfig = Pick<
  Config,
  | 'MAIL_PROVIDER'
  | 'SMTP_USER'
  | 'SMTP_PASS'
  | 'MAIL_FROM'
  | 'GMAIL_CLIENT_ID'
  | 'GMAIL_CLIENT_SECRET'
  | 'GMAIL_REFRESH_TOKEN'
  | 'RESEND_API_KEY'
  | 'MAIL_REPLY_TO'
>;

/** Dominio de los usuarios de la demo pública: sus mails no salen, van al log. */
export const demoMailDomain = '@demo.waver';

export function createMailSender(config: MailConfig, logger: Logger): MailSender {
  const { MAIL_PROVIDER, SMTP_USER, SMTP_PASS, MAIL_FROM } = config;
  if (MAIL_PROVIDER === 'resend') {
    if (!config.RESEND_API_KEY) throw new Error('resend necesita RESEND_API_KEY');
    return skipDemoMails(
      createResendSender({
        apiKey: config.RESEND_API_KEY,
        from: MAIL_FROM,
        replyTo: config.MAIL_REPLY_TO,
      }),
      logger,
    );
  }
  if (MAIL_PROVIDER === 'gmail-api') {
    const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN } = config;
    if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) {
      throw new Error(
        'gmail-api necesita GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET y GMAIL_REFRESH_TOKEN',
      );
    }
    return skipDemoMails(
      createGmailApiSender({
        clientId: GMAIL_CLIENT_ID,
        clientSecret: GMAIL_CLIENT_SECRET,
        refreshToken: GMAIL_REFRESH_TOKEN,
        from: MAIL_FROM,
      }),
      logger,
    );
  }
  if (!SMTP_USER || !SMTP_PASS) {
    // Solo pasa en desarrollo (en producción el SMTP es obligatorio, D29).
    logger.warn('Sin buzón de Ethereal: los mails se muestran en el log (pnpm mail:ethereal)');
    return createLogMailSender(logger);
  }
  return skipDemoMails(
    createSmtpSender(MAIL_PROVIDER, SMTP_USER, SMTP_PASS, MAIL_FROM, logger),
    logger,
  );
}

/** Los mails a direcciones de la demo (`@demo.waver`) no se mandan: se registran en el log. */
export function skipDemoMails(sender: MailSender, logger: Logger): MailSender {
  const log = createLogMailSender(logger);
  return {
    send: (mail) =>
      mail.to.toLowerCase().endsWith(demoMailDomain) ? log.send(mail) : sender.send(mail),
  };
}

function createSmtpSender(
  MAIL_PROVIDER: Exclude<MailConfig['MAIL_PROVIDER'], 'gmail-api' | 'resend'>,
  SMTP_USER: string,
  SMTP_PASS: string,
  MAIL_FROM: string,
  logger: Logger,
): MailSender {
  // Timeouts cortos: si el puerto está bloqueado (Render free bloquea SMTP), el trabajo falla
  // y se reintenta en vez de quedar colgado.
  const timeouts = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000 };
  const transport = nodemailer.createTransport(
    MAIL_PROVIDER === 'gmail'
      ? {
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
          ...timeouts,
        }
      : {
          host: 'smtp.ethereal.email',
          port: 587,
          auth: { user: SMTP_USER, pass: SMTP_PASS },
          ...timeouts,
        },
  );
  return {
    async send(mail) {
      const info = await transport.sendMail({ from: MAIL_FROM, ...mail });
      if (MAIL_PROVIDER === 'ethereal') {
        logger.info(
          { preview: nodemailer.getTestMessageUrl(info) },
          `mail de prueba: ${mail.subject}`,
        );
      }
    },
  };
}

export interface GmailApiOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  from: string;
}

const gmailTokenUrl = 'https://oauth2.googleapis.com/token';
const gmailSendUrl = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
/** Tope de cada llamada a un proveedor por HTTP: si no responde, el trabajo falla y se reintenta. */
const httpTimeoutMs = 15_000;

/**
 * Manda por la API de Gmail (HTTPS), porque Render free bloquea los puertos SMTP (D55).
 * nodemailer arma el mensaje y se envía como `raw` en base64url; el access token se pide con
 * el refresh token y se reusa hasta un minuto antes de que venza.
 */
export function createGmailApiSender(
  options: GmailApiOptions,
  fetchFn: typeof fetch = fetch,
): MailSender {
  const compiler = nodemailer.createTransport({ streamTransport: true, buffer: true });
  let token: { value: string; expiresAt: number } | undefined;

  async function accessToken(): Promise<string> {
    if (token && Date.now() < token.expiresAt) return token.value;
    const response = await fetchFn(gmailTokenUrl, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        refresh_token: options.refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(httpTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(
        `Gmail: no se pudo renovar el token (${response.status}) ${await response.text()}`,
      );
    }
    const body = (await response.json()) as { access_token: string; expires_in: number };
    token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
    return token.value;
  }

  return {
    async send(mail) {
      const info = await compiler.sendMail({ from: options.from, ...mail });
      const raw = info.message.toString('base64url');
      const response = await fetchFn(gmailSendUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ raw }),
        signal: AbortSignal.timeout(httpTimeoutMs),
      });
      if (!response.ok) {
        if (response.status === 401) token = undefined;
        throw new Error(
          `Gmail: no se pudo mandar el mail (${response.status}) ${await response.text()}`,
        );
      }
    },
  };
}

export interface ResendOptions {
  apiKey: string;
  from: string;
  replyTo?: string | undefined;
}

const resendSendUrl = 'https://api.resend.com/emails';

/**
 * Manda por la API de Resend (HTTPS) desde el dominio propio, con SPF, DKIM y DMARC (D56).
 * Sin SDK: un POST con el mensaje en JSON, como el resto de los proveedores por HTTP.
 */
export function createResendSender(
  options: ResendOptions,
  fetchFn: typeof fetch = fetch,
): MailSender {
  return {
    async send(mail) {
      const response = await fetchFn(resendSendUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: options.from,
          to: [mail.to],
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          ...(options.replyTo ? { reply_to: options.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(httpTimeoutMs),
      });
      if (!response.ok) {
        throw new Error(
          `Resend: no se pudo mandar el mail (${response.status}) ${await response.text()}`,
        );
      }
    },
  };
}

function createLogMailSender(logger: Logger): MailSender {
  return {
    send(mail) {
      logger.info({ to: mail.to, subject: mail.subject }, `mail (sin enviar):\n${mail.text}`);
      return Promise.resolve();
    },
  };
}

/** Guarda los mails en memoria: para los tests. */
export function createMemoryMailSender(): MailSender & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    send(mail) {
      sent.push(mail);
      return Promise.resolve();
    },
  };
}
