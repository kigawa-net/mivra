import { defineConfig } from 'vite';

const target = 'http://localhost:8787';

export default defineConfig({
  build: { outDir: '../admin/public', emptyOutDir: true },
  esbuild: { jsx: 'automatic' },
  server: {
    // Page navigations (Accept: text/html) to API-shaped paths must stay on the SPA in dev.
    proxy: Object.fromEntries(
      ['/health', '/auth', '/tenants', '/users', '/domains', '/mailboxes'].map((path) => [
        path,
        { target, bypass: (req: { headers: Record<string, string | string[] | undefined> }) => (String(req.headers.accept ?? '').includes('text/html') && path !== '/auth' && path !== '/health' ? '/index.html' : undefined) },
      ]),
    ),
  },
});
