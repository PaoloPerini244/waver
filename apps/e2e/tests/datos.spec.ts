import { expect, test } from '@playwright/test';
import { account, hold, login } from './helpers.ts';

test('descargar mis datos y borrar la cuenta', async ({ page, request }) => {
  const client = await account(request, 'Para Borrar');
  await page.goto('/entrar');
  await login(page, client.email);
  await expect(page).toHaveURL(/\/cuenta$/);

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Descargar mis datos' }).click();
  expect((await download).suggestedFilename()).toBe('waver-mis-datos.json');

  await page.getByRole('button', { name: 'Borrar mi cuenta' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Escribí tu contraseña para confirmar').fill('no es la clave');
  await hold(page, dialog.getByRole('button', { name: 'Borrar para siempre' }));
  await expect(dialog.getByText('La contraseña no es correcta')).toBeVisible();
  await dialog
    .getByLabel('Escribí tu contraseña para confirmar')
    .fill('una clave bien larga para e2e');
  await hold(page, dialog.getByRole('button', { name: 'Borrar para siempre' }));
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/entrar');
  await login(page, client.email);
  await expect(page.getByText('Mail o contraseña incorrectos')).toBeVisible();
});

test('la política de privacidad se abre desde el registro y desde el pie', async ({ page }) => {
  await page.goto('/registro');
  await page.getByRole('link', { name: 'política de privacidad' }).click();
  await expect(page).toHaveURL(/\/privacidad$/);
  await expect(page.getByRole('heading', { name: 'Política de privacidad' })).toBeVisible();
  await expect(page.getByText('Ley 25.326').first()).toBeVisible();

  await page.goto('/');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacidad' }).click();
  await expect(page).toHaveURL(/\/privacidad$/);
});
