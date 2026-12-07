// CSRF tokens (SEC-03, plan v2 §5): HMAC-SHA-256 over the browser's current state.
//
// - Before login the token is bound to the random pre-authentication identifier held in
//   the browser's HttpOnly pre-auth cookie.
// - After login it is bound to the active session (via its stored token hash).
// A token minted for one state is useless in any other, so rotating the state (login,
// logout, password change) invalidates every earlier token.
import { createHmac, timingSafeEqual } from 'node:crypto';

export function createCsrf(csrfKey) {
  const sign = (binding) => createHmac('sha256', csrfKey).update(binding).digest('base64url');

  return Object.freeze({
    forPreAuth: (preAuthId) => sign(`pre-auth:${preAuthId}`),
    forSession: (sessionTokenHash) => sign(`session:${sessionTokenHash.toString('hex')}`),
    // Constant-time comparison; the length check first is required by timingSafeEqual and
    // reveals nothing useful (every valid token has the same length).
    matches(presented, expected) {
      if (typeof presented !== 'string' || typeof expected !== 'string') return false;
      const a = Buffer.from(presented);
      const b = Buffer.from(expected);
      return a.length === b.length && timingSafeEqual(a, b);
    },
  });
}
