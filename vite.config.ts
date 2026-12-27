import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const proxy = { target: 'http://127.0.0.1:4711', changeOrigin: false };
export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  // Nothing is put into the code as a data: address, because the page only loads files from this server.
  build: { outDir: '../../dist/web', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 700 },
  server: { port: 4712, host: '127.0.0.1', proxy: { '^/api/': proxy, '^/app\\.webmanifest': proxy, '^/(icon-[\\w-]+\\.png|share\\.jpg|favicon\\.ico)': proxy } },
  test: { root: '.', include: ['test/**/*.test.ts'], testTimeout: 30_000 },
} as Parameters<typeof defineConfig>[0]);
