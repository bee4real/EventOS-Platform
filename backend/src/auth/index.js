// Authentication runtime: session loading, CSRF checks and the session lifecycle used by the
// login, logout, setup and password-change routes (plan v2 §4–§5).
//
// Lifecycle functions that touch the database are split from the cookie step:
//   const started = await auth.startSession(req, userId, { trx });  // inside the transaction
//   const csrfToken = auth.applySession(req, res, started);          // after it commits
// so a rolled-back transaction never sends the browser a cookie for a session that does
// not exist, and never clears the browser's previous state.
import { createCookieJar } from './cookies.js';
import { createCsrf } from './csrf.js';
import { deriveKeys } from './keys.js';
import { createSessionStore } from './sessions.js';
import { createSetupCodeHasher } from './setup-codes.js';
import { isWellFormedToken, newToken } from './tokens.js';
import { HttpError } from '../http/errors.js';
import { isSafeMethod } from '../http/security.js';

export function createAuth({ db, config, now = () => new Date() }) {
  const keys = deriveKeys(config.sessionSecret);
  const csrf = createCsrf(keys.csrfKey);
  const cookies = createCookieJar(config);
  const sessions = createSessionStore({ db, now });

  // Middleware: attaches req.auth ({ tokenHash, userId, role, expiresAt } or null) and the
  // browser's pre-authentication identifier. An unknown, expired or revoked session cookie
  // is cleared and the request continues as anonymous.
  async function loadSession(req, res, next) {
    req.auth = null;
    const preAuthId = cookies.readPreAuth(req);
    req.preAuthId = isWellFormedToken(preAuthId) ? preAuthId : null;
    req.presentedSessionToken = cookies.readSession(req) ?? null;
    if (req.presentedSessionToken !== null) {
      req.auth = await sessions.find(req.presentedSessionToken);
      if (!req.auth) cookies.clearSession(res);
    }
    next();
  }

  // Middleware: every state-changing request needs the CSRF token for the browser's current
  // state: the session's token when logged in, otherwise the pre-auth token.
  function verifyCsrf(req, _res, next) {
    if (isSafeMethod(req.method)) return next();
    const expected = req.auth
      ? csrf.forSession(req.auth.tokenHash)
      : req.preAuthId
        ? csrf.forPreAuth(req.preAuthId)
        : null;
    if (expected && csrf.matches(req.get('x-csrf-token'), expected)) return next();
    return next(new HttpError(403, 'csrf_invalid'));
  }

  // Returns the CSRF token for the current state, creating the pre-auth state if needed.
  function issueCsrfToken(req, res) {
    if (req.auth) return csrf.forSession(req.auth.tokenHash);
    if (!req.preAuthId) {
      req.preAuthId = newToken();
      cookies.setPreAuth(res, req.preAuthId);
    }
    return csrf.forPreAuth(req.preAuthId);
  }

  // Login / setup: revoke whatever session this browser presents, server-side and whoever it
  // belongs to (another account, or a stale session of the same account), then create a
  // fresh one. Prevents session fixation and leaves no orphaned session behind.
  async function startSession(req, userId, { trx } = {}) {
    if (req.presentedSessionToken) {
      await sessions.destroyByToken(req.presentedSessionToken, { trx });
    }
    return sessions.create(userId, { trx });
  }

  // Password change: revoke every session of the user (this browser's included) and create
  // a fresh one for this browser. Old cookies and CSRF tokens all stop working.
  async function replaceAllSessions(userId, { trx } = {}) {
    await sessions.destroyAllForUser(userId, { trx });
    return sessions.create(userId, { trx });
  }

  // After commit: send the new session cookie, end the pre-auth state and return the
  // session-bound CSRF token.
  function applySession(req, res, started) {
    cookies.setSession(res, started.token, started.expiresAt);
    cookies.clearPreAuth(res);
    req.preAuthId = null;
    req.auth = {
      tokenHash: started.tokenHash,
      userId: started.userId,
      expiresAt: started.expiresAt,
    };
    return csrf.forSession(started.tokenHash);
  }

  // Logout: delete the session row, clear the cookie and start a fresh pre-auth state.
  // Returns the new pre-auth CSRF token.
  async function endSession(req, res) {
    if (req.presentedSessionToken) await sessions.destroyByToken(req.presentedSessionToken);
    cookies.clearSession(res);
    req.auth = null;
    req.preAuthId = newToken();
    cookies.setPreAuth(res, req.preAuthId);
    return csrf.forPreAuth(req.preAuthId);
  }

  return Object.freeze({
    config,
    cookieNames: cookies.names,
    loadSession,
    verifyCsrf,
    issueCsrfToken,
    startSession,
    replaceAllSessions,
    applySession,
    endSession,
    revokeAllSessions: (userId, options) => sessions.destroyAllForUser(userId, options),
    // HMAC of a canonical setup code with the setup-code key (the key never leaves here).
    hashSetupCode: createSetupCodeHasher(keys.setupCodeKey),
    // Same code format and HMAC-SHA-256, with the recovery-specific key (Stage 14 phase 2).
    hashRecoveryCode: createSetupCodeHasher(keys.recoveryCodeKey),
    purgeExpiredSessions: () => sessions.purgeExpired(),
  });
}
