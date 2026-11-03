/* Serves the new web app with /api proxied to the new API (port 4332). */
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../apps/web', import.meta.url));

export default defineConfig({
  root,
  plugins: [preact()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:4322', '/assets': 'http://127.0.0.1:4322' },
  },
});
