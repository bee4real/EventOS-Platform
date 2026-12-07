import express from 'express';
import { getDb } from './db/knex.js';
import { errorHandler, HttpError } from './http/errors.js';
import { requireTrustedOrigin, securityHeaders } from './http/security.js';

const DEFAULT_READINESS_TIMEOUT_MS = 3_000;
const JSON_BODY_LIMIT = '16kb';

// Runs a trivial query; resolves only if PostgreSQL answers.
async function checkDatabase() {
  await getDb().raw('select 1');
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('readiness check timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Builds the Express application. Kept separate from server.js so it can be tested with
// Supertest without opening a network port. Dependencies can be replaced in tests.
//
// `auth` (from createAuth) is required: the security middleware is never optional.
// `routers` is a list of [path, router] pairs mounted under /api behind that middleware.
export function createApp({
  auth,
  routers = [],
  checkDatabase: checkDb = checkDatabase,
  readinessTimeoutMs = DEFAULT_READINESS_TIMEOUT_MS,
} = {}) {
  if (!auth) throw new Error('createApp requires the auth runtime (see src/auth/index.js)');

  const app = express();

  // Don't advertise the framework in response headers.
  app.disable('x-powered-by');
  // Exactly the number of proxies in front of Express (TRUST_PROXY), never "true".
  app.set('trust proxy', auth.config.trustProxy);

  app.use(securityHeaders(auth.config));

  // All API routes live under /api, matching the Vercel /api/* rewrite (ARC-15).

  // Liveness: the process is up. Never touches the database.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'eventos-backend' });
  });

  // Readiness: the backend can reach PostgreSQL. Details stay in the server log, as an
  // error code only; the response never includes connection details or error text.
  app.get('/api/health/ready', async (_req, res) => {
    try {
      await withTimeout(Promise.resolve().then(checkDb), readinessTimeoutMs);
      res.json({ status: 'ready', service: 'eventos-backend' });
    } catch (error) {
      console.warn(`Readiness check failed (${error?.code ?? error?.name ?? 'error'}).`);
      res.status(503).json({ status: 'unavailable', service: 'eventos-backend' });
    }
  });

  // Order matters: reject foreign origins first, then identify the session, then require
  // the CSRF token for its state, and only then parse the request body.
  //
  // The one exception is Safaricom's M-Pesa callback: a server-to-server POST without an
  // Origin or CSRF token (SEC-03). It is protected by its secret URL token, request-id
  // matching and STK Query verification instead (Stage 10, D1).
  const isMpesaCallback = (req) =>
    req.method === 'POST' && /^\/payments\/stk\/callback\/[^/]+$/.test(req.path);
  const exceptMpesaCallback = (middleware) => (req, res, next) =>
    isMpesaCallback(req) ? next() : middleware(req, res, next);

  app.use(
    '/api',
    exceptMpesaCallback(
      requireTrustedOrigin(auth.config, () => new HttpError(403, 'origin_rejected')),
    ),
    auth.loadSession,
    exceptMpesaCallback(auth.verifyCsrf),
    express.json({ limit: JSON_BODY_LIMIT }),
  );

  for (const [path, router] of routers) app.use(`/api${path}`, router);

  // Unknown API routes return JSON rather than Express's default HTML page.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use(errorHandler);

  return app;
}
