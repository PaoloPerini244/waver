import { expect, test, type Locator, type Page } from '@playwright/test';
import { bookableBusiness, login } from './helpers.ts';

/** Mantiene apretado un botón con hold to confirm (HoldButton) hasta que se llena. */
async function hold(page: Page, button: Locator) {
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(1500);
  await page.mouse.up();
}

test('servicios: guardar con progreso y archivar manteniendo apretado', async ({
  page,
  request,
}) => {
  const business = await bookableBusiness(request);
  await page.goto(`/entrar?next=/panel/${business.businessId}/servicios`);
  await login(page, business.owner.email);

  // Crear: el botón del modal es un ProgressButton.
  await page.getByRole('button', { name: 'Nuevo servicio' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Nombre').fill('Barba');
  await form.getByLabel('Duración (min)').fill('20');
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(form).toBeHidden();
  const row = page.getByRole('row', { name: /Barba/ });
  await expect(row).toBeVisible();

  // Archivar: un clic suelto no confirma; hay que mantener apretado.
  await row.getByRole('button', { name: 'Archivar' }).click();
  const confirm = page.getByRole('dialog', { name: '¿Archivar el servicio?' });
  const holdButton = confirm.getByRole('button', { name: 'Archivar' });
  await holdButton.click();
  await expect(confirm).toBeVisible();
  await hold(page, holdButton);
  await expect(confirm).toBeHidden();
  await expect(row.getByText('Archivado')).toBeVisible();
});
