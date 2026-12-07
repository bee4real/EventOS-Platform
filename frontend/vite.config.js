import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { reactBundleCheck } from './scripts/react-bundle-check.js';

// `vite preview` serves the production build with the same page headers Vercel adds
// (vercel.json is the single source), so the production-build e2e run also exercises the
// real Content-Security-Policy.
const vercelPageHeaders = Object.fromEntries(
  JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
    .headers.find((rule) => rule.source === '/((?!api/).*)')
    .headers.map(({ key, value }) => [key, value]),
);

// Local stand-in for the Vercel rewrite (ARC-15): the browser calls /api/* on the
// frontend's own origin and the dev server forwards it to the Express backend.
// EVENTOS_API_TARGET (dev tooling only, never bundled: no VITE_ prefix) lets the
// end-to-end tests point at a separate backend instance.
const apiProxy = {
  '/api': {
    target: process.env.EVENTOS_API_TARGET ?? 'http://127.0.0.1:3000',
    changeOrigin: false,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), reactBundleCheck()],
  build: {
    rolldownOptions: {
      output: {
        // Stage 14 final fix (DECISIONS.md OPEN-17, option A): React, React DOM and the
        // scheduler go in their own chunk. Without this, Vite 8.3.8's bundler sometimes emitted
        // React twice and the production app rendered a blank page. reactBundleCheck() fails
        // the build if that ever happens again.
        codeSplitting: {
          groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: apiProxy,
    headers: vercelPageHeaders,
  },
  // Component tests (Vitest + React Testing Library). End-to-end tests live in e2e/.
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
    setupFiles: ['./src/test/setup.js'],
  },
});
