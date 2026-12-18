import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  account,
  allowEmailResend,
  login,
  password,
  rememberEmailMfa,
  rememberTotp,
  setEmailCode,
  totpCode,
} from './helpers.ts';

/** Segundo factor por mail (Hito 25): activar, entrar, reenviar, recuperar y pasarse a la app. */
async function expectAccessible(page: Page) {
  await expect(page.locator('.ant-spin-spinning')).toHaveCount(0);
  await expect(page.locator('.ant-skeleton')).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map(
      (v) =>
        `${new URL(page.url()).pathname} ${v.id}: ${v.help} (${v.nodes
          .map((n) => `${n.html.slice(0, 160)} ${n.any[0]?.message ?? ''}`)
          .join(', ')})`,
    ),
  ).toEqual([]);
}

async function passwordStep(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto('/entrar?next=/cuenta');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByText('Segundo factor', { exact: true })).toBeVisible();
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`modo ${colorScheme}`, () => {
    test.use({ colorScheme });

    test('activar por mail, entrar, reenviar, recuperar y pasarse a la app', async ({
      page,
      request,
    }) => {
      // Reloj falso que corre normal: deja adelantar la espera de «Reenviar».
      await page.clock.install();
      const { email } = await account(request);
      await page.goto('/entrar?next=/cuenta');
      await login(page, email);
      await expect(page).toHaveURL(/\/cuenta$/);

      // Activar: elegir el mail, la contraseña y el código que llegó.
      await page.getByRole('radio', { name: /Código por mail/ }).check();
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Activar el segundo factor' }).click();
      await page.getByLabel('Tu contraseña').fill(password);
      await page.getByRole('button', { name: 'Empezar' }).click();
      await expect(page.getByText('Te mandamos un código de 6 dígitos a tu mail')).toBeVisible();
      await expectAccessible(page);
      await page.getByLabel('Código del mail').fill(await setEmailCode(email, 'setup'));
      await page.getByRole('button', { name: 'Activar', exact: true }).click();
      const codes = page.getByLabel('Códigos de recuperación');
      await expect(codes).toBeVisible();
      const recoveryCodes = ((await codes.textContent()) ?? '').split('\n');
      expect(recoveryCodes).toHaveLength(10);
      rememberEmailMfa(email);
      await page.getByRole('button', { name: 'Ya los guardé' }).click();
      await expect(page.getByText(/Activado con código por mail/)).toBeVisible();

      // Entrar: el código llega al mail (enmascarado en pantalla); «Reenviar» espera un minuto.
      await passwordStep(page, email);
      await expect(page.getByText(`${email.slice(0, 2)}•••@example.com`)).toBeVisible();
      await expect(
        page.getByRole('button', { name: /Reenviar el código en \d+ s/ }),
      ).toBeDisabled();
      await expectAccessible(page);
      await allowEmailResend(email);
      await page.clock.fastForward('01:05');
      await page.getByRole('button', { name: 'Reenviar el código', exact: true }).click();
      await expect(page.getByText('Te mandamos un código nuevo.')).toBeVisible();
      await page.getByLabel('Código del mail').fill(await setEmailCode(email));
      await page.getByRole('button', { name: 'Verificar' }).click();
      await expect(page).toHaveURL(/\/cuenta$/);

      // Recuperar: sin acceso al mail, un código de recuperación (sirve una vez).
      await passwordStep(page, email);
      await page.getByRole('button', { name: /usar un código de recuperación/i }).click();
      await page.getByLabel('Código de recuperación').fill(recoveryCodes[0] ?? '');
      await page.getByRole('button', { name: 'Verificar' }).click();
      await expect(page).toHaveURL(/\/cuenta$/);
      await expect(page.getByText(/Te quedan 9 códigos de recuperación/)).toBeVisible();

      // Pasarse a la app: el mail sigue hasta confirmar el primer código de la app.
      await page.getByRole('button', { name: 'Cambiar a la app autenticadora' }).click();
      await page.getByLabel('Tu contraseña').fill(password);
      await page.getByRole('button', { name: 'Empezar' }).click();
      const secret = (await page.locator('#seguridad code').textContent()) ?? '';
      await page.getByLabel('Código de la app').fill(await totpCode(secret));
      await page.getByRole('button', { name: 'Activar', exact: true }).click();
      await expect(page.getByLabel('Códigos de recuperación')).toBeVisible();
      rememberTotp(email, secret);
      await page.getByRole('button', { name: 'Ya los guardé' }).click();
      await expect(page.getByText(/Activado con la app autenticadora/)).toBeVisible();
      await expect(page.getByText(/Te quedan 10 códigos de recuperación/)).toBeVisible();
    });
  });
}

test('un administrador con el código por mail entra al panel del negocio', async ({
  page,
  request,
}) => {
  const { email } = await account(request, 'Dueña con mail');
  expect((await request.post('/api/v1/me/mfa/email/start', { data: { password } })).status()).toBe(
    202,
  );
  const enable = await request.post('/api/v1/me/mfa/email/enable', {
    data: { code: await setEmailCode(email, 'setup') },
  });
  expect(enable.ok()).toBe(true);
  rememberEmailMfa(email);
  const res = await request.post('/api/v1/businesses', {
    data: {
      name: 'Negocio con mail',
      slug: `e2e-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Cordoba',
    },
  });
  expect(res.ok()).toBe(true);
  const { business } = (await res.json()) as { business: { id: string } };

  await page.goto(`/entrar?next=/panel/${business.id}`);
  await login(page, email);
  await expect(page).toHaveURL(new RegExp(`/panel/${business.id}`));
  await expect(page.getByText('Negocio con mail').first()).toBeVisible();
  await expect(page.getByText(/activar el segundo factor/i)).toHaveCount(0);
});
