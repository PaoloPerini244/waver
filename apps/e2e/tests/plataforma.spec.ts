import { expect, test } from '@playwright/test';
import pg from 'pg';
import { account, confirmEmail, demoInvite, enableMfa, login, password } from './helpers.ts';

/** Panel de la plataforma (Hitos 17 y 18): el mail de PLATFORM_ADMINS lo ve; el resto, 404. */
const adminEmail = 'plataforma-e2e@example.com';

test('el administrador de la plataforma ve el resumen, los negocios y las cuentas; otra cuenta, no', async ({
  page,
  request,
}) => {
  // El mail es fijo (va en PLATFORM_ADMINS): se borra lo que haya dejado un reintento.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('delete from users where email = $1', [adminEmail]);
  } finally {
    await client.end();
  }
  const res = await request.post('/api/v1/auth/register', {
    data: {
      name: 'Admin Plataforma',
      email: adminEmail,
      password,
      inviteCode: await demoInvite('signup'),
    },
  });
  expect(res.ok()).toBe(true);
  await confirmEmail(adminEmail);
  expect(
    (await request.post('/api/v1/auth/login', { data: { email: adminEmail, password } })).ok(),
  ).toBe(true);
  // La plataforma solo acepta la app: el código por mail no se puede ni empezar.
  const byEmail = await request.post('/api/v1/me/mfa/email/start', { data: { password } });
  expect(byEmail.status()).toBe(403);
  expect(((await byEmail.json()) as { error: { code: string } }).error.code).toBe(
    'MFA_APP_REQUIRED',
  );
  await enableMfa(request, adminEmail);

  await page.goto('/entrar?next=/plataforma');
  await login(page, adminEmail);
  await expect(page).toHaveURL(/\/plataforma$/);
  await expect(page.getByRole('heading', { name: 'Plataforma' })).toBeVisible();
  await expect(page.getByText('Con segundo factor')).toBeVisible();
  await expect(page.getByText('Turnos por día (30 días)')).toBeVisible();
  await expect(page.locator('canvas').first()).toBeVisible();
  // Solo mirar: ningún botón en el resumen.
  await expect(page.locator('main .ant-card').getByRole('button')).toHaveCount(0);

  // Cuentas: buscar la propia y saltar a la lista de negocios.
  await page.getByRole('tab', { name: 'Cuentas' }).click();
  await expect(page).toHaveURL(/\/plataforma\/cuentas$/);
  await page.getByRole('searchbox', { name: 'Buscar por mail o nombre' }).fill(adminEmail);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: adminEmail })).toBeVisible();
  await expect(page.getByText('Segundo factor').first()).toBeVisible();

  // Negocios: la lista (la demo y los de otros tests) y el detalle del primero.
  await page.getByRole('tab', { name: 'Negocios' }).click();
  await expect(page).toHaveURL(/\/plataforma\/negocios$/);
  const first = page.locator('main tbody a').first();
  await expect(first).toBeVisible();
  const name = (await first.textContent()) ?? '';
  await first.click();
  await expect(page).toHaveURL(/\/plataforma\/negocios\/[0-9a-f-]{36}$/);
  await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.getByText('Turnos en total')).toBeVisible();
  // Ningún botón en el detalle: solo mirar.
  await expect(page.locator('main .ant-card').getByRole('button')).toHaveCount(0);

  // Auditoría de ese negocio; sin el filtro, también las lecturas del panel.
  await page.getByRole('link', { name: 'Ver auditoría' }).click();
  await expect(page).toHaveURL(/\/plataforma\/auditoria\?negocio=[0-9a-f-]{36}$/);
  await expect(page.getByText('Un negocio')).toBeVisible();
  await page.locator('.ant-tag-close-icon').click();
  await expect(page.getByText('platform.view').first()).toBeVisible();

  await page.getByRole('tab', { name: 'Seguridad' }).click();
  await expect(page.getByText('Administradores de negocio sin segundo factor')).toBeVisible();
  await page.getByRole('tab', { name: 'Operación' }).click();
  await expect(page.getByText('Último pulso del cron')).toBeVisible();
  await page.getByRole('tab', { name: 'Privacidad' }).click();
  await expect(page.getByText('Exportaciones de datos')).toBeVisible();

  // Otra cuenta: la página no existe y la API responde 404.
  await page.context().clearCookies();
  await account(page.request);
  expect((await page.request.get('/api/v1/platform/summary')).status()).toBe(404);
  await page.goto('/plataforma');
  await expect(page.getByText(/no existe|no encontr/i).first()).toBeVisible();
});
