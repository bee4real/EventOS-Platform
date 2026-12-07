import { createApiRouters } from './api.js';
import { createApp } from './app.js';
import { loadAuthConfig, SESSION_PURGE_INTERVAL_MS } from './auth/config.js';
import { createAuth } from './auth/index.js';
import { closeDb, getDb } from './db/knex.js';
import { advanceLifecycleQuietly, LIFECYCLE_INTERVAL_MS } from './events/lifecycle.js';
import { createNotificationSender, loadMailConfig } from './notifications/notifications.js';
import { createAnalyticsClient } from './forecasts/client.js';
import { loadAnalyticsConfig } from './forecasts/config.js';
import { createForecastService } from './forecasts/forecasts.service.js';
import { createDarajaAuth } from './payments/daraja/auth.js';
import { loadCheckoutConfig } from './payments/daraja/config.js';
import { createStkClient } from './payments/daraja/stk.js';
import { createPaymentsService } from './payments/payments.service.js';

// PORT is what hosting platforms such as Render provide; BACKEND_PORT is the local setting.
const port = Number(process.env.PORT ?? process.env.BACKEND_PORT ?? 3000);
// Local default is loopback only. Hosting platforms set HOST=0.0.0.0 explicitly.
const host = process.env.HOST ?? '127.0.0.1';
const RECONCILE_INTERVAL_MS = 30_000;

// Fails fast (without printing any value) if SESSION_SECRET or FRONTEND_ORIGIN is invalid.
const auth = createAuth({ db: getDb, config: loadAuthConfig() });

// M-Pesa checkout (sandbox only, PAY-01) is optional: without a valid Daraja configuration
// the rest of EventOS runs and checkout answers 503. The message names variables only.
let payments;
try {
  const darajaConfig = loadCheckoutConfig();
  payments = createPaymentsService({
    db: getDb,
    stk: createStkClient(darajaConfig, createDarajaAuth(darajaConfig)),
    callbackToken: darajaConfig.callbackToken,
  });
  console.log(`M-Pesa checkout enabled (Daraja ${darajaConfig.environment}).`);
} catch (error) {
  payments = createPaymentsService({ db: getDb });
  console.warn(`M-Pesa checkout disabled: ${error.message}`);
}

// Attendance forecasting (Stage 13, ARC-08) is optional: without a valid analytics
// configuration everything else runs and forecasts report "unavailable". Names only in logs.
let forecasts;
try {
  forecasts = createForecastService({
    db: getDb,
    client: createAnalyticsClient(loadAnalyticsConfig()),
  });
  console.log('Attendance forecasting enabled.');
} catch (error) {
  forecasts = createForecastService({ db: getDb });
  console.warn(`Attendance forecasting disabled: ${error.message}`);
}

// Expired and idle sessions are deleted at startup and every 15 minutes.
async function purgeSessions() {
  try {
    await auth.purgeExpiredSessions();
  } catch (error) {
    console.warn(`Session clean-up failed (${error?.code ?? error?.name ?? 'error'}).`);
  }
}
purgeSessions();
const purgeTimer = setInterval(purgeSessions, SESSION_PURGE_INTERVAL_MS);
purgeTimer.unref();

// Payment reconciliation (PAY-05, PAY-08): expire overdue reservations and confirm pending
// payments with STK Query, at startup and every 30 seconds. Runs in this single process,
// like the login limiter (SEC-09).
let reconciling = false;
async function reconcilePayments() {
  if (reconciling) return;
  reconciling = true;
  try {
    await payments.reconcile();
  } catch (error) {
    console.warn(`Payment reconciliation failed (${error?.code ?? error?.name ?? 'error'}).`);
  } finally {
    reconciling = false;
  }
}
reconcilePayments();
const reconcileTimer = setInterval(reconcilePayments, RECONCILE_INTERVAL_MS);
reconcileTimer.unref();

// FB-06: start Published events whose start time has passed, at startup and every 30 s.
advanceLifecycleQuietly(getDb);
const lifecycleTimer = setInterval(() => advanceLifecycleQuietly(getDb), LIFECYCLE_INTERVAL_MS);
lifecycleTimer.unref();

// FB-23: deliver queued email notifications every 15 s (SMTP_URL; without it nothing is
// sent and rows are marked not_configured). The sender never logs addresses or content.
const notifications = createNotificationSender({ db: getDb, ...loadMailConfig() });
const notifyTimer = setInterval(() => {
  notifications
    .flush()
    .catch((error) =>
      console.warn(`Notification sending failed (${error?.code ?? error?.name ?? 'error'}).`),
    );
}, 15_000);
notifyTimer.unref();

const routers = createApiRouters({ auth, db: getDb, payments, forecasts });

const server = createApp({ auth, routers }).listen(port, host, () => {
  console.log(`EventOS backend listening on http://${host}:${port}`);
});

const shutdown = (signal) => {
  console.log(`${signal} received, closing EventOS backend`);
  clearInterval(purgeTimer);
  clearInterval(reconcileTimer);
  clearInterval(lifecycleTimer);
  clearInterval(notifyTimer);
  server.close(async () => {
    await payments.settled().catch(() => {});
    await closeDb().catch(() => {});
    process.exit(0);
  });
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
