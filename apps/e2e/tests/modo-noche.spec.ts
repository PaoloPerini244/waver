import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { bookableBusiness, login } from './helpers.ts';

/** Modo noche: sigue al sistema la primera vez, se elige con sol y luna y se recuerda. */
async function expectAccessible(page: Page) {
  await expect(page.locator('#root')).not.toBeEmpty();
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

test.use({ colorScheme: 'dark' });

test('pantallas en modo noche', async ({ page, request }) => {
  const business = await bookableBusiness(request);
  for (const path of ['/', '/entrar', '/registro', `/${business.slug}`]) {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expectAccessible(page);
  }

  await page.goto('/entrar');
  await login(page, business.owner.email);
  await expect(page).toHaveURL(/\/panel\/[^/]+$/); // con un solo negocio, directo a su panel
  await expectAccessible(page);
  for (const section of ['agenda', 'clientes', 'servicios', 'reglas', 'equipo']) {
    await page.goto(`/panel/${business.businessId}/${section}`);
    await expectAccessible(page);
  }
  await page.goto('/cuenta');
  await expectAccessible(page);
});

test('el modo elegido se recuerda al recargar', async ({ page }) => {
  await page.goto('/');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');

  await page.getByRole('button', { name: 'Cambiar a modo día' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('button', { name: 'Cambiar a modo noche' })).toBeVisible();

  await page.getByRole('button', { name: 'Cambiar a modo noche' }).click();
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
});
