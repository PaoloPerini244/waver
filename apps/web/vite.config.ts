import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * En desarrollo, el ícono se sirve sin caché y también en `/favicon.ico` (que el navegador
 * pide solo), para que no quede el de otro proyecto que antes usó el puerto 5180.
 */
function freshFavicon(): Plugin {
  const svg = readFileSync(new URL('./public/favicon.svg', import.meta.url));
  return {
    name: 'waver-fresh-favicon',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.match(/^\/favicon\.(ico|svg)(\?|$)/)) return next();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Cache-Control', 'no-store');
        res.end(svg);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), freshFavicon()],
  server: {
    port: 5180,
    strictPort: true,
    // En desarrollo, /api va a la API local (en producción lo hace el Worker, `worker/index.ts`).
    proxy: { '/api': 'http://localhost:3100' },
  },
});
