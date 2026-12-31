import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// `pnpm --filter @abcc/web dev` shows the screen with live reload. The data
// comes from a running `abcc serve`; open the page with the '#key=...' part of
// the link that it printed. The server refuses other pages, so the proxy
// speaks to it as a program would: without an Origin.
export default defineConfig({
  plugins: [tailwindcss(), react()],
  build: { outDir: 'dist/app', emptyOutDir: true },
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: process.env.ABCC_SERVER ?? 'http://127.0.0.1:4620',
        changeOrigin: true,
        configure: (proxy) => proxy.on('proxyReq', (request) => request.removeHeader('origin')),
      },
    },
  },
  test: { environment: 'node' },
});
