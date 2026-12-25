import { expect, test } from '@playwright/test';
import { confirmEmail, demoInvite, login, newEmail, password } from './helpers.ts';

test('crear cuenta, salir y volver a entrar', async ({ page }) => {
  const email = newEmail();
  await page.goto('/registro');
  await page.getByLabel('Nombre').fill('Persona E2E');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByLabel('Código de invitación').fill(await demoInvite('signup'));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();

  // Sin sesión hasta abrir el enlace del mail; sin confirmar, no entra.
  await expect(page.getByText('Revisá tu mail')).toBeVisible();
  await page.goto('/entrar');
  await login(page, email);
  await expect(page.getByText('Mail o contraseña incorrectos')).toBeVisible();

  await confirmEmail(email);
  await login(page, email);
  await expect(page).toHaveURL(/\/cuenta$/);
  // Mi cuenta termina de cargar con la tarjeta del segundo factor; si el menú se abre antes, puede
  // cerrarse mientras se acomoda la página: se vuelve a abrir.
  await expect(page.getByRole('button', { name: 'Activar el segundo factor' })).toBeVisible();
  await expect(async () => {
    const salir = page.getByRole('menuitem', { name: 'Salir' });
    if (!(await salir.isVisible())) {
      await page.getByRole('button', { name: /menú de la cuenta/ }).click();
    }
    await salir.click({ timeout: 2_000 });
  }).toPass();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/entrar');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill('una clave que no es');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByText('Mail o contraseña incorrectos')).toBeVisible();

  await login(page, email);
  await expect(page).toHaveURL(/\/cuenta$/);
  await expect(page.getByText(email).first()).toBeVisible();
});

test('«Revisá tu mail» sigue sola cuando el mail se confirma en otro dispositivo', async ({
  page,
}) => {
  const email = newEmail();
  await page.goto('/registro');
  await page.getByLabel('Nombre').fill('Persona E2E');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByLabel('Código de invitación').fill(await demoInvite('signup'));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page.getByText('Revisá tu mail')).toBeVisible();

  // Como abrir el enlace en el celular: la base marca el mail confirmado y esta ventana entra.
  await confirmEmail(email);
  await expect(page).toHaveURL(/\/cuenta$/, { timeout: 15_000 });
  await expect(page.getByText('Mail confirmado')).toBeVisible();
});

test('abrir el enlace de confirmación ya usado no deja trabado a nadie', async ({ page }) => {
  // Sin sesión (otro navegador): explica que alcanza con entrar.
  await page.goto('/verificar-mail?token=enlace-ya-usado');
  await expect(page.getByText('No pudimos confirmar tu mail')).toBeVisible();
  await expect(page.getByText('desde otro dispositivo')).toBeVisible();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/entrar$/);

  // Confirmó en el celular y después abre el mismo mail en la PC, que ya entró sola.
  const email = newEmail();
  await page.goto('/registro');
  await page.getByLabel('Nombre').fill('Persona E2E');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByLabel('Código de invitación').fill(await demoInvite('signup'));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(page.getByText('Revisá tu mail')).toBeVisible();
  await confirmEmail(email);
  await expect(page).toHaveURL(/\/cuenta$/, { timeout: 15_000 });
  await page.goto('/verificar-mail?token=enlace-ya-usado');
  await expect(page.getByText('Tu mail ya está confirmado')).toBeVisible();
  await page.getByRole('button', { name: 'Ir a Mi cuenta' }).click();
  await expect(page).toHaveURL(/\/cuenta$/);
});

test('«Revisá tu mail» avisa de Spam y reenvía el mail sin sesión', async ({ page }) => {
  const email = newEmail();
  await page.goto('/registro');
  await page.getByLabel('Nombre').fill('Persona E2E');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByLabel('Código de invitación').fill(await demoInvite('signup'));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();

  await expect(page.getByText('revisá Spam o Promociones')).toBeVisible();
  await page.getByRole('button', { name: 'Reenviar mail' }).click();
  await expect(page.getByText('te mandamos un mail nuevo')).toBeVisible();
  // Cuenta regresiva: no deja pedirlo de nuevo enseguida.
  await expect(page.getByRole('button', { name: /Reenviar mail \(\d+ s\)/ })).toBeDisabled();

  // Desde «Entrar», con el mail sin confirmar, también se puede reenviar.
  await page.goto('/entrar');
  await login(page, email);
  await expect(page.getByText('Mail o contraseña incorrectos')).toBeVisible();
  await page.getByRole('button', { name: 'Reenviar mail' }).click();
  await expect(page.getByText('te mandamos un mail nuevo')).toBeVisible();
});
