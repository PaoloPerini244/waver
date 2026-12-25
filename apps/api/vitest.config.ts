import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          environment: 'node',
          retry: 1,
          // Comparten la cola de pg-boss: un archivo por vez, para que cada uno procese sus mails.
          fileParallelism: false,
          testTimeout: 20_000,
        },
      },
    ],
  },
});
