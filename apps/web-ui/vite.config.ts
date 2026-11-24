import { defineConfig } from 'vite';

export default defineConfig({
  build: { outDir: '../web/public', emptyOutDir: true },
  esbuild: { jsx: 'automatic' },
  server: { proxy: { '/api': 'http://localhost:8787', '/health': 'http://localhost:8787' } },
});
