import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { bookableBusiness, login } from './helpers.ts';

/** Sin problemas graves ni críticos de WCAG 2.1 A y AA (axe-core). */
async function expectAccessible(page: Page) {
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

test('pantallas públicas', async ({ page, request }) => {
  const business = await bookableBusiness(request);
  for (const path of [
    '/',
    '/entrar',
    '/registro',
    '/recuperar-clave',
    '/privacidad',
    `/${business.slug}`,
  ]) {
    await page.goto(path);
    await expect(page.locator('#root')).not.toBeEmpty();
    await expect(page.locator('.ant-spin-spinning')).toHaveCount(0);
    await expect(page.locator('.ant-skeleton')).toHaveCount(0);
    await expectAccessible(page);
  }
});

test('pantallas con sesión', async ({ page, request }) => {
  const business = await bookableBusiness(request);
  await page.goto('/entrar');
  await login(page, business.owner.email);
  await expect(page).toHaveURL(/\/panel\/[^/]+$/); // con un solo negocio, directo a su panel
  await expectAccessible(page);
  for (const section of ['agenda', 'clientes', 'servicios', 'reglas', 'equipo', 'auditoria']) {
    await page.goto(`/panel/${business.businessId}/${section}`);
    await expect(page.locator('#root')).not.toBeEmpty();
    await expect(page.locator('.ant-spin-spinning')).toHaveCount(0);
    await expect(page.locator('.ant-skeleton')).toHaveCount(0);
    await expectAccessible(page);
  }
  await page.goto('/cuenta');
  await expectAccessible(page);
});
