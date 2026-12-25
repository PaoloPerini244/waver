import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { bookableBusiness, login } from './helpers.ts';

/** De celular a escritorio: sin scroll horizontal, con el shell y sin problemas de axe. */
const viewports = [
  { name: 'celular', width: 360, height: 780 },
  { name: 'escritorio', width: 1440, height: 900 },
];

async function expectFits(page: Page) {
  await expect(page.locator('.ant-spin-spinning')).toHaveCount(0);
  await expect(page.locator('.ant-skeleton')).toHaveCount(0);
  const overflow = await page
    .locator('html')
    .evaluate((html) => html.scrollWidth - html.clientWidth);
  expect(overflow, `scroll horizontal en ${page.url()}`).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const viewport of viewports) {
  test(`pantallas en ${viewport.name}`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    const business = await bookableBusiness(request);
    for (const path of ['/', '/entrar', `/${business.slug}`]) {
      await page.goto(path);
      await expect(page.getByRole('link', { name: 'Waver' })).toBeVisible();
      await expectFits(page);
    }

    await page.goto('/entrar');
    await login(page, business.owner.email);
    await expect(page).toHaveURL(/\/panel\/[^/]+$/); // con un solo negocio, directo a su panel
    await expectFits(page);
    for (const section of ['', '/agenda', '/servicios', '/recursos', '/equipo']) {
      await page.goto(`/panel/${business.businessId}${section}`);
      await expectFits(page);
    }

    // El menú del panel: barra lateral en escritorio, cajón en celular.
    await page.goto(`/panel/${business.businessId}`);
    if (viewport.width < 768) {
      await page.getByRole('button', { name: 'Abrir el menú' }).click();
    }
    await page.getByRole('menuitem', { name: 'Servicios' }).click();
    await expect(page).toHaveURL(/\/servicios$/);

    await page.getByRole('button', { name: /menú de la cuenta/ }).click();
    // «Mi cuenta» también está en la barra lateral: el del menú desplegable.
    await page.locator('.ant-dropdown').getByRole('menuitem', { name: 'Mi cuenta' }).click();
    await expect(page).toHaveURL(/\/cuenta$/);
    await expectFits(page);
  });
}
