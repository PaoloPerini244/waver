import { expect, test } from '@playwright/test';
import { bookableBusiness, bookingLink, hold, login, newEmail, tomorrow } from './helpers.ts';

test('un cliente reserva sin cuenta, el negocio lo ve y el cliente cancela desde el mail', async ({
  page,
  browser,
  request,
  baseURL,
}) => {
  const business = await bookableBusiness(request);
  const email = newEmail();
  const day = tomorrow();

  await page.goto(`/${business.slug}?servicio=${business.serviceId}&fecha=${day}`);
  await expect(page.getByText('Peluquería E2E').first()).toBeVisible();
  await page.getByRole('button', { name: '10:30' }).click();
  await page.getByLabel('Nombre').fill('Cliente E2E');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Teléfono').fill('351 555 1234');
  await page.getByRole('button', { name: 'Reservar a las 10:30' }).click();
  await expect(page.getByText('¡Turno confirmado!')).toBeVisible();
  await expect(page.getByText('Revisá tu mail')).toBeVisible();

  // El negocio lo ve en la agenda de ese día.
  const ownerPage = await browser.newPage();
  await ownerPage.goto(`${baseURL}/entrar?next=/panel/${business.businessId}/agenda`);
  await login(ownerPage, business.owner.email);
  await ownerPage.getByRole('button', { name: 'Siguiente' }).click();
  await expect(ownerPage.getByText('Cliente E2E')).toBeVisible();
  await ownerPage.close();

  // Desde el enlace del mail, sin cuenta.
  await page.goto(await bookingLink(email));
  await expect(page.getByText('Peluquería E2E').first()).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await hold(page, page.getByRole('button', { name: 'Cancelar turno' }));
  await expect(page.getByText('Cancelado')).toBeVisible();
});
