// /api/auth routes: session status, attendee registration, login, logout, password change.
// Built on the Stage 3 runtime (`auth`): it owns cookies, CSRF and the session lifecycle.
import { randomBytes } from 'node:crypto';
import express from 'express';
import {
  accountResetSchema,
  emptySchema,
  loginSchema,
  passwordChangeSchema,
  registerSchema,
  staffSetupSchema,
} from './auth.schemas.js';
import { createAuthService } from './auth.service.js';
import { hashPassword, verifyPassword } from './password.js';
import { createRecoveryService } from './recovery.service.js';
import { normalizeSetupCode } from './setup-codes.js';
import { createStaffService } from '../users/staff.service.js';
import { logActivity } from '../activity/activity.service.js';
import { enqueue } from '../notifications/notifications.js';
import { loadOrganiserContext } from '../authz/event-access.js';
import { requireAuth } from '../authz/require-auth.js';
import { HttpError } from '../http/errors.js';
import { parseBody } from '../http/validate.js';

// FB-15: organiser and sub-organiser logins appear in the organiser's live activity; admin
// logins in the platform audit trail (FB-25). Nothing about the request (IP, browser) is kept.
async function logLogin(trx, user) {
  if (!['organiser', 'sub_organiser', 'admin'].includes(user.role)) return;
  const org = await loadOrganiserContext(() => trx, { userId: user.id, role: user.role });
  await logActivity(trx, {
    organiserId: org?.organiserId ?? null,
    actorId: user.id,
    actorRole: user.role,
    action: 'account.login',
  });
}

export function createAuthRouter({ auth, db, limiter, now = () => new Date() }) {
  const router = express.Router();
  const accounts = createAuthService({ db });
  const staff = createStaffService();
  const recovery = createRecoveryService({ db, hashCode: auth.hashRecoveryCode });

  // Throws 429 (with Retry-After) when this email+IP or IP has too many recent failures.
  const enforceLimit = (req, res, email) => {
    const retryAfter = limiter.retryAfterSeconds(req.ip, email);
    if (retryAfter > 0) {
      res.set('Retry-After', String(retryAfter));
      throw new HttpError(429, 'too_many_attempts');
    }
  };

  // Current user (or null) and the CSRF token for this browser's state. Creates the
  // pre-authentication state for anonymous browsers.
  router.get('/session', async (req, res) => {
    const user = req.auth ? await accounts.findActiveUser(req.auth.userId) : null;
    res.json({ user, csrfToken: auth.issueCsrfToken(req, res) });
  });

  // FR-01: public registration creates attendees only, and signs the new attendee in.
  router.post('/register', async (req, res) => {
    const input = parseBody(registerSchema, req.body);
    const passwordHash = await hashPassword(input.password);
    const { user, started } = await db().transaction(async (trx) => {
      const created = await accounts.createAttendee(trx, { ...input, passwordHash });
      await enqueue(trx, created.id, 'account.created', {}, `account:${created.id}`);
      return { user: created, started: await auth.startSession(req, created.id, { trx }) };
    });
    res.status(201).json({ user, csrfToken: auth.applySession(req, res, started) });
  });

  // FR-01, ST-01: any role can log in; every failure is the same generic 401 and creates
  // no session.
  router.post('/login', async (req, res) => {
    const { email, password } = parseBody(loginSchema, req.body);
    enforceLimit(req, res, email);

    const result = await accounts.authenticate(email, password);
    if (!result) {
      limiter.recordFailure(req.ip, email);
      throw new HttpError(401, 'invalid_credentials');
    }
    limiter.recordSuccess(req.ip, email);

    // Upgrade an outdated hash while the plaintext is available (computed outside the
    // transaction so no connection is held during Argon2 work).
    const upgradedHash = result.needsRehash ? await hashPassword(password) : null;
    const started = await db().transaction(async (trx) => {
      if (upgradedHash) await accounts.updatePasswordHash(trx, result.user.id, upgradedHash);
      await logLogin(trx, result.user);
      return auth.startSession(req, result.user.id, { trx });
    });
    res.json({ user: result.user, csrfToken: auth.applySession(req, res, started) });
  });

  // Gate-staff one-time setup (plan v2 §2): email + setup code + the staff member's own new
  // password. Every failure is the same generic 401 and is rate-limited like a login. The
  // new password is hashed before the lookup, so success and failure cost the same work.
  router.post('/setup', async (req, res) => {
    const { email, setupCode, newPassword } = parseBody(staffSetupSchema, req.body);
    enforceLimit(req, res, email);

    const canonical = normalizeSetupCode(setupCode);
    // A malformed code still goes through the same path, with a hash nothing can match.
    const codeHash = canonical ? auth.hashSetupCode(canonical) : randomBytes(32);
    const passwordHash = await hashPassword(newPassword);

    const outcome = await db().transaction(async (trx) => {
      const user = await staff.completeSetup(trx, { email, codeHash, passwordHash, at: now() });
      if (!user) return null;
      await auth.revokeAllSessions(user.id, { trx });
      return { user, started: await auth.startSession(req, user.id, { trx }) };
    });
    if (!outcome) {
      limiter.recordFailure(req.ip, email);
      throw new HttpError(401, 'invalid_setup_code');
    }
    limiter.recordSuccess(req.ip, email);
    res.json({ user: outcome.user, csrfToken: auth.applySession(req, res, outcome.started) });
  });

  // Account recovery (Stage 14 phase 2; OPEN-16; R3). Mirrors /setup: rate-limited like a
  // login, the new password hashed before any lookup (equal work), and ONE generic 401 for
  // every failure — unknown or inactive account, wrong, malformed, expired, revoked or used
  // code, a setup code, or R1 failing at redemption. On success every session of the account
  // is revoked and this browser is signed in.
  router.post('/reset', async (req, res) => {
    const { email, recoveryCode, newPassword } = parseBody(accountResetSchema, req.body);
    enforceLimit(req, res, email);

    const canonical = normalizeSetupCode(recoveryCode);
    // A malformed code still goes through the same path, with a hash nothing can match.
    const codeHash = canonical ? auth.hashRecoveryCode(canonical) : randomBytes(32);
    const passwordHash = await hashPassword(newPassword);

    const outcome = await db().transaction(async (trx) => {
      const user = await recovery.redeemInTransaction(trx, { email, codeHash });
      if (!user) return null;
      await accounts.updatePasswordHash(trx, user.id, passwordHash);
      await auth.revokeAllSessions(user.id, { trx });
      return { user, started: await auth.startSession(req, user.id, { trx }) };
    });
    if (!outcome) {
      limiter.recordFailure(req.ip, email);
      throw new HttpError(401, 'invalid_recovery_code');
    }
    limiter.recordSuccess(req.ip, email);
    console.info(`Account recovery completed (user ${outcome.user.id}).`);
    res.json({ user: outcome.user, csrfToken: auth.applySession(req, res, outcome.started) });
  });

  // Ends the session server-side (if any) and returns the new pre-auth CSRF token.
  router.post('/logout', async (req, res) => {
    parseBody(emptySchema, req.body);
    res.json({ csrfToken: await auth.endSession(req, res) });
  });

  // Requires the current password. Revokes every session of the user and gives this
  // browser a fresh one (plan v2 §4).
  router.post('/password', requireAuth, async (req, res) => {
    const { currentPassword, newPassword } = parseBody(passwordChangeSchema, req.body);
    const credentials = await accounts.findCredentials(req.auth.userId);
    if (!credentials) throw new HttpError(401, 'unauthenticated');
    enforceLimit(req, res, credentials.email);

    if (!(await verifyPassword(credentials.passwordHash, currentPassword))) {
      limiter.recordFailure(req.ip, credentials.email);
      throw new HttpError(403, 'invalid_current_password');
    }
    limiter.recordSuccess(req.ip, credentials.email);

    const passwordHash = await hashPassword(newPassword);
    const started = await db().transaction(async (trx) => {
      await accounts.updatePasswordHash(trx, req.auth.userId, passwordHash);
      return auth.replaceAllSessions(req.auth.userId, { trx });
    });
    res.json({ csrfToken: auth.applySession(req, res, started) });
  });

  return router;
}
