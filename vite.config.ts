import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER_PORT = Number(process.env.COCKPIT_PORT) || 4317;

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5317,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${SERVER_PORT}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: '../dist/web',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
  test: {
    root: '.',
    include: ['tests/**/*.test.ts'],
    // Server modules open SQLite on import: keep tests away from the real state folder.
    env: { COCKPIT_STATE_DIR: join(tmpdir(), 'pr-cockpit-test'), COCKPIT_DB: ':memory:' },
  },
} as any);
