import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { account, login, password, rememberTotp, totpCode } from './helpers.ts';

/** Segundo factor (Hito 16): activar, entrar con código y recuperar, en los dos modos. */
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

    test('activar, entrar con código y recuperar con un código de recuperación', async ({
      page,
      request,
    }) => {
      const { email } = await account(request);
      await page.goto('/entrar?next=/cuenta');
      await login(page, email);
      await expect(page).toHaveURL(/\/cuenta$/);

      // Activar: contraseña, QR (o la clave a mano) y el primer código.
      await page.getByRole('button', { name: 'Activar el segundo factor' }).click();
      await page.getByLabel('Tu contraseña').fill(password);
      await page.getByRole('button', { name: 'Empezar' }).click();
      const secret = (await page.locator('#seguridad code').textContent()) ?? '';
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
      await expectAccessible(page);
      await page.getByLabel('Código de la app').fill(await totpCode(secret));
      await page.getByRole('button', { name: 'Activar', exact: true }).click();
      const codes = page.getByLabel('Códigos de recuperación');
      await expect(codes).toBeVisible();
      await expectAccessible(page);
      const recoveryCodes = ((await codes.textContent()) ?? '').split('\n');
      expect(recoveryCodes).toHaveLength(10);
      rememberTotp(email, secret);
      await page.getByRole('button', { name: 'Ya los guardé' }).click();
      await expect(page.getByText('Te quedan 10 códigos de recuperación')).toBeVisible();

      // Entrar: la contraseña sola no alcanza, falta el código.
      await passwordStep(page, email);
      await expectAccessible(page);
      await page.getByLabel('Código de la app').fill(await totpCode(secret));
      await page.getByRole('button', { name: 'Verificar' }).click();
      await expect(page).toHaveURL(/\/cuenta$/);

      // Recuperar: perdió el celular, entra con un código de recuperación (sirve una vez).
      await passwordStep(page, email);
      await page.getByRole('button', { name: /usar un código de recuperación/ }).click();
      await page.getByLabel('Código de recuperación').fill(recoveryCodes[0] ?? '');
      await expectAccessible(page);
      await page.getByRole('button', { name: 'Verificar' }).click();
      await expect(page).toHaveURL(/\/cuenta$/);
      await expect(page.getByText('Te quedan 9 códigos de recuperación')).toBeVisible();
    });
  });
}

test('un administrador sin segundo factor no entra al panel', async ({ page, request }) => {
  const { email } = await account(request, 'Dueño sin MFA');
  const res = await request.post('/api/v1/businesses', {
    data: {
      name: 'Negocio sin MFA',
      slug: `e2e-${randomUUID().slice(0, 8)}`,
      timezone: 'America/Argentina/Cordoba',
    },
  });
  const { business } = (await res.json()) as { business: { id: string } };
  await page.goto(`/entrar?next=/panel/${business.id}`);
  await login(page, email);
  await expect(page.getByText(/activar el segundo factor en Mi cuenta/)).toBeVisible();
  await page.getByRole('link', { name: 'Activar el segundo factor' }).click();
  await expect(page.getByText(/Administrás un negocio/)).toBeVisible();
});
