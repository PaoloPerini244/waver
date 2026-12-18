import { defineConfig, devices } from '@playwright/test';
import { e2eMfaKey } from './tests/helpers.ts';

// E2E de los recorridos principales (ver 🛠️ Guía de desarrollo › Tests). Corren en el CI contra
// un Postgres temporal: levantan la API (3100) y la web (5180, que pasa /api a la API).
const appUrl = 'http://localhost:5180';
const databaseUrl = process.env.DATABASE_URL ?? '';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 1,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: appUrl,
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Cordoba',
    trace: 'retain-on-failure',
    // Sin animaciones (craft y antd): los popups quedan quietos y los clics no esperan transiciones.
    reducedMotion: 'reduce',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      name: 'API',
      command: 'pnpm --filter @waver/api start',
      url: 'http://localhost:3100/api/v1/health/live',
      reuseExistingServer: !process.env.CI,
      env: {
        NODE_ENV: 'test',
        APP_URL: appUrl,
        DATABASE_URL: databaseUrl,
        DATABASE_URL_DIRECT: process.env.DATABASE_URL_DIRECT ?? databaseUrl,
        SESSION_SECRET: 's'.repeat(32),
        MFA_KEY: e2eMfaKey,
        CRON_SECRET: 'c'.repeat(32),
        LOG_LEVEL: 'warn',
        PLATFORM_ADMINS: 'plataforma-e2e@example.com',
        BOT_FAKE_LLM: 'true',
      },
    },
    {
      name: 'Web',
      command: 'pnpm --filter @waver/web dev',
      url: appUrl,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
