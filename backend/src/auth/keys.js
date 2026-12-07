// Purpose-specific keys derived from SESSION_SECRET with HKDF-SHA-256, so a key used for
// one job (CSRF tokens) can never be confused with another (setup-code hashing).
import { hkdfSync } from 'node:crypto';

const SALT = 'eventos-auth-v1';

export function deriveKeys(sessionSecret) {
  const derive = (info) => Buffer.from(hkdfSync('sha256', sessionSecret, SALT, info, 32));
  const csrfKey = derive('csrf-token');
  const setupCodeKey = derive('account-setup-code');
  // Stage 14: recovery codes use their own key, so a setup code can never pass as one.
  const recoveryCodeKey = derive('account-recovery-code');
  const keys = {};
  Object.defineProperties(keys, {
    csrfKey: { get: () => csrfKey, enumerable: false },
    setupCodeKey: { get: () => setupCodeKey, enumerable: false },
    recoveryCodeKey: { get: () => recoveryCodeKey, enumerable: false },
  });
  return Object.freeze(keys);
}
