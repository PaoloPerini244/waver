import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import pg from 'pg';

export const password = 'una clave bien larga para e2e';
export const newEmail = () => `e2e-${randomUUID()}@example.com`;

/**
 * Los mails salen al log en el CI: para no depender de leerlos, la cuenta se confirma directo en
 * la base temporal (lo mismo que hace abrir el enlace del mail).
 */
export async function confirmEmail(email: string) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('update users set email_verified_at = now() where email = $1', [email]);
  } finally {
    await client.end();
  }
}

/** El token del enlace del mail del turno que usan los E2E. */
export const knownBookingToken = 'token-de-e2e-para-el-turno';

/**
 * El enlace para gestionar el turno sale en un mail que los E2E no leen: espera a que la cola lo
 * cree y pisa su hash con el de `knownBookingToken`, como hace la API (`SESSION_SECRET` de
 * playwright.config.ts). Devuelve la ruta de la página del turno.
 */
export async function bookingLink(customerEmail: string) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      const { rows } = await client.query<{ id: string }>(
        `select k.id from bookings k join business_customers c on c.id = k.business_customer_id
          where c.email = $1 and k.access_token_hash is not null`,
        [customerEmail],
      );
      const bookingId = rows[0]?.id;
      if (bookingId) {
        const hash = createHmac('sha256', 's'.repeat(32))
          .update(knownBookingToken)
          .digest('base64url');
        await client.query('update bookings set access_token_hash = $1 where id = $2', [
          hash,
          bookingId,
        ]);
        return `/turnos/ver?token=${knownBookingToken}`;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`no se creó el enlace del turno de ${customerEmail}`);
  } finally {
    await client.end();
  }
}

/** La API de los E2E cifra el segundo factor con esta clave (`MFA_KEY` en playwright.config.ts). */
export const e2eMfaKey = 'm'.repeat(32);
export const knownEmailCode = '135790';
const emailMfaAccounts = new Set<string>();

/**
 * El código por mail sale en un mail que los E2E no leen: espera a que la cola lo cree (vence 10
 * minutos después del último envío) y pisa su hash con el de `knownEmailCode`, como hace la API.
 */
export async function setEmailCode(email: string, purpose: 'login' | 'setup' = 'login') {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      const { rows } = await client.query<{ user_id: string }>(
        `select c.user_id from mfa_email_codes c join users u on u.id = c.user_id
          where u.email = $1 and c.purpose = $2 and c.code_hash is not null
            and c.expires_at >= c.sent_at + interval '10 minutes'`,
        [email, purpose],
      );
      const userId = rows[0]?.user_id;
      if (userId) {
        const hash = createHmac('sha256', e2eMfaKey)
          .update(`email-code|${userId}|${purpose}|${knownEmailCode}`)
          .digest('base64url');
        await client.query(
          'update mfa_email_codes set code_hash = $1, attempts = 0 where user_id = $2 and purpose = $3',
          [hash, userId, purpose],
        );
        return knownEmailCode;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`no se creó el código por mail de ${email}`);
  } finally {
    await client.end();
  }
}

/**
 * Corre el último envío un minuto atrás para que la API deje pedir otro («Reenviar») y borra el
 * código anterior: así `setEmailCode` espera el nuevo.
 */
export async function allowEmailResend(email: string, purpose: 'login' | 'setup' = 'login') {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `update mfa_email_codes set sent_at = sent_at - interval '61 seconds',
              code_hash = null, expires_at = null
        where purpose = $2 and user_id = (select id from users where email = $1)`,
      [email, purpose],
    );
  } finally {
    await client.end();
  }
}

export function rememberEmailMfa(email: string) {
  totpSecrets.delete(email);
  emailMfaAccounts.add(email);
}

/** Cuenta creada por la API, con el mail confirmado y la sesión en `request`. */
export async function account(request: APIRequestContext, name = 'Cliente E2E') {
  const email = newEmail();
  const res = await request.post('/api/v1/auth/register', {
    data: { name, email, password, inviteCode: await demoInvite('signup') },
  });
  if (!res.ok()) throw new Error(`registro: ${res.status()}`);
  await confirmEmail(email);
  // El registro no abre sesión (no revela si el mail ya tenía cuenta): se entra con la clave.
  const login = await request.post('/api/v1/auth/login', { data: { email, password } });
  if (!login.ok()) throw new Error(`login: ${login.status()}`);
  return { email, name };
}

async function ok(res: Awaited<ReturnType<APIRequestContext['post']>>, what: string) {
  if (!res.ok()) throw new Error(`${what}: ${res.status()} ${await res.text()}`);
  return res.json() as Promise<Record<string, unknown>>;
}

/** Secreto TOTP de cada cuenta con segundo factor (para que `login` complete el código). */
const totpSecrets = new Map<string, string>();
const lastSteps = new Map<string, number>();

function totpAt(secret: string, step: number) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/**
 * Código TOTP que todavía no se usó: la API acepta un paso de cada lado y rechaza repetir uno,
 * así que si ya se usaron el actual y el siguiente, espera al próximo paso de 30 s.
 */
export async function totpCode(secret: string) {
  const current = () => Math.floor(Date.now() / 30_000);
  let step = Math.max(current(), (lastSteps.get(secret) ?? -1) + 1);
  while (step > current() + 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    step = Math.max(current(), (lastSteps.get(secret) ?? -1) + 1);
  }
  lastSteps.set(secret, step);
  return totpAt(secret, step);
}

export function rememberTotp(email: string, secret: string) {
  emailMfaAccounts.delete(email);
  totpSecrets.set(email, secret);
}

/** Activa el segundo factor por la API (obligatorio para administrar un negocio). */
export async function enableMfa(request: APIRequestContext, email: string) {
  const setup = await ok(
    await request.post('/api/v1/me/mfa/setup', { data: { password } }),
    'mfa setup',
  );
  const secret = String(setup.secret);
  await ok(
    await request.post('/api/v1/me/mfa/enable', { data: { code: await totpCode(secret) } }),
    'mfa enable',
  );
  rememberTotp(email, secret);
  return secret;
}

/** Negocio con un servicio «Corte» de 30 min y un recurso «Ana» que atiende de 9 a 18 todos los días. */
export async function bookableBusiness(request: APIRequestContext) {
  const owner = await account(request, 'Dueña E2E');
  await enableMfa(request, owner.email);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const created = (await ok(
    await request.post('/api/v1/businesses', {
      data: { name: 'Peluquería E2E', slug, timezone: 'America/Argentina/Cordoba' },
    }),
    'negocio',
  )) as { business: { id: string } };
  const businessId = created.business.id;
  const base = `/api/v1/businesses/${businessId}`;
  await ok(
    await request.patch(`${base}/settings`, {
      data: { minNoticeMinutes: 0, slotIntervalMinutes: 30, maxActiveBookingsPerCustomer: 5 },
    }),
    'reglas',
  );
  const service = (await ok(
    await request.post(`${base}/services`, {
      data: { name: 'Corte', durationMinutes: 30, priceCents: 800000 },
    }),
    'servicio',
  )) as { id: string };
  const resource = (await ok(
    await request.post(`${base}/resources`, { data: { name: 'Ana' } }),
    'recurso',
  )) as { id: string };
  await ok(
    await request.put(`${base}/resources/${resource.id}/services`, {
      data: { serviceIds: [service.id] },
    }),
    'servicios del recurso',
  );
  await ok(
    await request.put(`${base}/resources/${resource.id}/availability`, {
      data: {
        rules: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          startTime: '09:00',
          endTime: '18:00',
        })),
      },
    }),
    'horario',
  );
  return { owner, slug, businessId, serviceId: service.id };
}

/** Mañana en la zona del negocio (`YYYY-MM-DD`): lejos de la antelación y del horario de hoy. */
export function tomorrow() {
  const now = new Date(Date.now() + 86_400_000);
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Cordoba' });
}

export async function login(page: Page, email: string) {
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  const secret = totpSecrets.get(email);
  if (emailMfaAccounts.has(email)) {
    await page.getByLabel('Código del mail').fill(await setEmailCode(email));
    await page.getByRole('button', { name: 'Verificar' }).click();
  } else if (secret) {
    await page.getByLabel('Código de la app').fill(await totpCode(secret));
    await page.getByRole('button', { name: 'Verificar' }).click();
  }
}

/**
 * Invitación de la portada (`bot` para `/probar`, `signup` para crear cuenta), cargada directo en la base temporal (lo mismo que
 * `demo:invite`): se guarda el hash del código normalizado, como en `@waver/shared`.
 */
export async function demoInvite(kind: 'bot' | 'signup' = 'bot', label = 'E2E') {
  const chars = randomUUID().replace(/-/g, '').toUpperCase().slice(0, 12);
  const code = `WV-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
  const hash = createHash('sha256')
    .update(code.replace(/[^A-Z0-9]/g, ''))
    .digest('hex');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `insert into demo_invites (code_hash, kind, label, expires_at, max_uses)
       values ($1, $2, $3, now() + interval '1 day', 20)`,
      [hash, kind, label],
    );
  } finally {
    await client.end();
  }
  return code;
}

/** Mantiene apretado un botón con hold to confirm (HoldButton) hasta que se llena. */
export async function hold(page: Page, button: Locator) {
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(1500);
  await page.mouse.up();
}
