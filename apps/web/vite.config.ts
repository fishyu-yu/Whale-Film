import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  build: {
    /* Poster artwork owns /assets (legacy contract); build output lives under /static. */
    assetsDir: 'static',
    target: 'es2022',
    cssCodeSplit: false,
    assetsInlineLimit: 2048,
    reportCompressedSize: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/preact')) return 'preact';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:4322', '/assets': 'http://127.0.0.1:4322' },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
} as never);
