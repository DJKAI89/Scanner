import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Added to the built page only (the dev server needs inline scripts).
const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com", "img-src 'self' data: blob: https:",
  "connect-src 'self' https://api.upstox.com https://*.upstox.com wss://*.upstox.com https://api.github.com",
  "frame-src https://*.tradingview.com", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'",
].join('; ');
const cspPlugin = {
  name: 'csp-meta',
  apply: 'build',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' }],
};

export default defineConfig({
  plugins: [react(), cspPlugin],
  base: '/Scanner/',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  server: {
    port: 3000,
    open: true,
  },
});
