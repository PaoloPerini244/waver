import { expect, test } from '@playwright/test';
import { demoInvite } from './helpers.ts';

// La portada y `/probar` con el bot falso (BOT_FAKE_LLM en la API del E2E) y la demo sembrada.

test('la portada lleva a la demo, al bot y al registro', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Ver la demo/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Crear cuenta \(con invitación\)/ })).toBeVisible();
  await page.getByRole('button', { name: /Probá el bot \(con invitación\)/ }).click();
  await expect(page).toHaveURL(/\/probar$/);
  await expect(page.getByLabel('Código de acceso')).toBeVisible();
});

test('con un código vigente, el bot contesta con horarios y muestra lo que ve el negocio', async ({
  page,
}) => {
  const code = await demoInvite('bot', 'Cliente E2E');
  await page.goto('/probar');
  await page.getByLabel('Código de acceso').fill('WV-0000-0000-0000');
  await page.getByLabel('Código de acceso').press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();

  await page.getByLabel('Código de acceso').fill(code);
  await page.getByLabel('Código de acceso').press('Enter');
  await expect(page.getByText('¡Hola, Cliente E2E!', { exact: false })).toBeVisible();
  await expect(page.getByText('Lo que ve el negocio').first()).toBeVisible();

  const chat = page.getByLabel('Conversación con el bot');
  await page.getByLabel('Tu mensaje').fill('¿Qué horarios tienen esta semana?');
  await page.getByRole('button', { name: /Enviar/ }).click();
  await expect(chat.getByText(/Horarios libres de/)).toBeVisible();

  await page.getByLabel('Tu mensaje').fill('Pasame una receta de empanadas');
  await page.getByRole('button', { name: /Enviar/ }).click();
  await expect(
    chat.getByText('Solo puedo ayudarte con los turnos de acá.', { exact: false }),
  ).toBeVisible();
});
