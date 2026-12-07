// Argon2id password hashing (SEC-02, D2). Plaintext passwords are never stored or logged.
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

// OWASP Password Storage Cheat Sheet minimum for Argon2id: 19 MiB, 2 passes, 1 lane.
export const PASSWORD_HASH_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
});

// D5: 12–128 characters. Route-level Zod schemas enforce this for users; the byte cap here
// is a defensive limit so no caller can hand Argon2 an unbounded input.
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
const MAX_PASSWORD_BYTES = 4 * PASSWORD_MAX_LENGTH;

function assertPasswordInput(password) {
  if (typeof password !== 'string' || Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
    throw new TypeError('Password must be a string within the allowed length');
  }
}

export async function hashPassword(password) {
  assertPasswordInput(password);
  return argon2.hash(password, PASSWORD_HASH_OPTIONS);
}

// Never throws for bad input or a malformed stored hash: either simply fails verification.
export async function verifyPassword(storedHash, password) {
  if (typeof storedHash !== 'string' || typeof password !== 'string') return false;
  if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) return false;
  try {
    return await argon2.verify(storedHash, password);
  } catch {
    return false;
  }
}

// True when a stored hash should be replaced at the next successful login: a different
// Argon2 variant (argon2's own check ignores the variant), older version or weaker costs.
export function passwordNeedsRehash(storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('$argon2id$')) return true;
  try {
    return argon2.needsRehash(storedHash, PASSWORD_HASH_OPTIONS);
  } catch {
    return true;
  }
}

const randomSecret = () => randomBytes(32).toString('base64url');

// A hash of a random value that is thrown away: no password can ever match it. Used for
// accounts that must not be able to log in yet (gate staff before setup, plan v2 §2).
export function createUnusablePasswordHash() {
  return hashPassword(randomSecret());
}

let dummyHash = null;

// Spends the same Argon2 work as a real verification when the email is unknown, so response
// timing does not reveal which emails have accounts. Always resolves to false.
export async function verifyAgainstDummyHash(password) {
  dummyHash ??= createUnusablePasswordHash();
  await verifyPassword(await dummyHash, password);
  return false;
}
