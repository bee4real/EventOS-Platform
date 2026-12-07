// One-time gate-staff setup codes (D4, plan v2 §2).
//
// A code is 20 characters from Crockford's base32 alphabet (no I, L, O or U), so it carries
// 100 bits from the operating system's CSPRNG. It is shown as XXXX-XXXX-XXXX-XXXX-XXXX.
// When typed back, case, spaces and dashes are ignored, and the easily confused letters
// O -> 0 and I/L -> 1 are mapped as Crockford's scheme specifies.
//
// Only HMAC-SHA-256(setupCodeKey, canonical code) is stored. The key is derived from
// SESSION_SECRET (keys.js), so changing SESSION_SECRET invalidates outstanding codes.
import { createHmac, randomInt } from 'node:crypto';

export const SETUP_CODE_TTL_MS = 72 * 60 * 60 * 1000; // A1: 72 hours
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 20;
const CANONICAL = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

// Returns the canonical (unformatted) form of a new random code.
export function generateSetupCode() {
  let code = '';
  for (let i = 0; i < LENGTH; i += 1) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

export const formatSetupCode = (canonical) => canonical.match(/.{4}/g).join('-');

// Canonical form of user input, or null if it cannot be a setup code.
export function normalizeSetupCode(input) {
  if (typeof input !== 'string' || input.length > 64) return null;
  const canonical = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return CANONICAL.test(canonical) ? canonical : null;
}

export function createSetupCodeHasher(setupCodeKey) {
  return (canonical) => createHmac('sha256', setupCodeKey).update(canonical).digest();
}
