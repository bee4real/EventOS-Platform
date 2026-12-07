// End-to-end tests (TC-08 groundwork, DEF-07 accessibility checks).
//
// Runs its own backend (port 3100) against the TEST database only — TEST_DATABASE_URL from
// the root .env, whose name must end in "_test" — and its own Vite server (port 5180), so
// it never touches eventos_dev or the normal dev servers. No value from .env is printed.
import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import { cameraFile } from './e2e/fake-camera.js';

try {
  process.loadEnvFile(new URL('../.env', import.meta.url));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? '';
const testDatabaseName = URL.canParse(testDatabaseUrl)
  ? decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1))
  : '';
if (!testDatabaseName.endsWith('_test')) {
  throw new Error('E2E tests need TEST_DATABASE_URL naming a database that ends in "_test".');
}

// Stage 13: the Python analytics service runs with the READ-ONLY analytics role on the TEST
// database. ANALYTICS_TEST_DATABASE_URL wins; otherwise the read-only URL is derived from
// ANALYTICS_DATABASE_URL with the test database's name (same roles on both databases). The
// value is never printed. Each run uses a fresh random service token.
function readOnlyTestUrl() {
  const explicit = process.env.ANALYTICS_TEST_DATABASE_URL ?? '';
  if (URL.canParse(explicit) && !/[<>]/.test(explicit)) return explicit;
  const base = process.env.ANALYTICS_DATABASE_URL ?? '';
  if (!URL.canParse(base) || /[<>]/.test(base)) return null;
  const url = new URL(base);
  url.pathname = `/${encodeURIComponent(testDatabaseName)}`;
  return url.toString();
}
const analyticsDatabaseUrl = readOnlyTestUrl();
if (!analyticsDatabaseUrl) {
  throw new Error(
    'E2E tests need ANALYTICS_TEST_DATABASE_URL, or ANALYTICS_DATABASE_URL (read-only role) to derive it.',
  );
}
const ANALYTICS_PORT = 8100;
const ANALYTICS_TOKEN = randomBytes(32).toString('base64url');

const API_PORT = 3100;
const FAKE_DARAJA_PORT = 3200;
const WEB_PORT = 5180;
export const BASE_URL = `http://localhost:${WEB_PORT}`;

// Which frontend the suite runs against (Stage 14 final fix, DECISIONS.md OPEN-17):
//   unset (default)      the Vite dev server, as before;
//   E2E_TARGET=production  a fresh production build (`vite build`, which fails on a duplicate
//                          React; see scripts/react-bundle-check.js) served by `vite preview`
//                          with vercel.json's page headers, including the CSP.
// Same port and origin either way, so the backend and every test are unchanged.
const target = process.env.E2E_TARGET ?? 'development';
if (!['development', 'production'].includes(target)) {
  throw new Error('E2E_TARGET must be "production" or unset.');
}
const frontendServer =
  target === 'production'
    ? {
        command: `npx vite build && npx vite preview --port ${WEB_PORT} --strictPort`,
        url: BASE_URL,
        timeout: 180_000,
        reuseExistingServer: false,
        // NODE_ENV must be production: the root .env (loaded above) sets development, and
        // `vite build` would then bundle React's development build instead.
        env: { EVENTOS_API_TARGET: `http://127.0.0.1:${API_PORT}`, NODE_ENV: 'production' },
      }
    : {
        command: `npx vite --port ${WEB_PORT} --strictPort`,
        url: BASE_URL,
        reuseExistingServer: false,
        env: { EVENTOS_API_TARGET: `http://127.0.0.1:${API_PORT}` },
      };

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  globalTeardown: './e2e/global-teardown.js',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
  },
  // Each project's Chromium uses a fake camera that shows its own synthetic test ticket's QR
  // code (written by global setup; Stage 11 D4). Camera permission is granted automatically.
  projects: [
    ['desktop-chromium', devices['Desktop Chrome']],
    ['mobile-chromium', devices['Pixel 7']],
  ].map(([name, device]) => ({
    name,
    use: {
      ...device,
      permissions: ['camera'],
      launchOptions: {
        args: [
          '--use-fake-ui-for-media-stream',
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-video-capture=${cameraFile(name)}`,
        ],
      },
    },
  })),
  webServer: [
    // Local fake Daraja (Stage 10): the e2e backend never talks to Safaricom.
    {
      command: `node e2e/fake-daraja.js`,
      url: `http://127.0.0.1:${FAKE_DARAJA_PORT}/health`,
      reuseExistingServer: false,
      env: { FAKE_DARAJA_PORT: String(FAKE_DARAJA_PORT) },
    },
    // Stage 13 forecasting service (Python, read-only role on the TEST database).
    {
      command: `.venv\\Scripts\\python.exe -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port ${ANALYTICS_PORT}`,
      cwd: '../analytics',
      url: `http://127.0.0.1:${ANALYTICS_PORT}/health`,
      reuseExistingServer: false,
      env: {
        ANALYTICS_SERVICE_TOKEN: ANALYTICS_TOKEN,
        ANALYTICS_DATABASE_URL: analyticsDatabaseUrl,
      },
    },
    {
      command: 'node src/server.js',
      cwd: '../backend',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: testDatabaseUrl,
        PORT: String(API_PORT),
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        FRONTEND_ORIGIN: BASE_URL,
        TRUST_PROXY: '0',
        // Fake Daraja settings override anything in .env, so real sandbox credentials are
        // never used by automated tests. The test-only base URL is honoured only when
        // NODE_ENV=test and only for a loopback address.
        DARAJA_ENV: 'sandbox',
        DARAJA_CONSUMER_KEY: 'fake-e2e-key',
        DARAJA_CONSUMER_SECRET: 'fake-e2e-secret',
        DARAJA_SHORTCODE: '174379',
        DARAJA_PASSKEY: 'fake-e2e-passkey',
        DARAJA_TEST_BASE_URL: `http://127.0.0.1:${FAKE_DARAJA_PORT}`,
        DARAJA_CALLBACK_URL: `http://127.0.0.1:${API_PORT}`,
        DARAJA_CALLBACK_TOKEN: randomBytes(32).toString('base64url'),
        ANALYTICS_URL: `http://127.0.0.1:${ANALYTICS_PORT}`,
        ANALYTICS_SERVICE_TOKEN: ANALYTICS_TOKEN,
      },
    },
    frontendServer,
  ],
});
