// Random tokens for session cookies and pre-authentication state. 32 bytes (256 bits) from
// the operating system's CSPRNG, encoded as 43 base64url characters.
import { createHash, randomBytes } from 'node:crypto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const newToken = () => randomBytes(32).toString('base64url');

export const isWellFormedToken = (value) => typeof value === 'string' && TOKEN_PATTERN.test(value);

// Only this 32-byte SHA-256 digest is stored; the token itself never reaches the database.
export const hashToken = (token) => createHash('sha256').update(token, 'utf8').digest();
