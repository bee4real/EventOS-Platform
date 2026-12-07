// Unit tests for tokens, key derivation, CSRF tokens and cookie handling.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { cookieNames, cookieOptions, readCookie } from './cookies.js';
import { createCsrf } from './csrf.js';
import { deriveKeys } from './keys.js';
import { hashToken, isWellFormedToken, newToken } from './tokens.js';
import { FAKE_SESSION_SECRET } from '../../test/support/auth.js';

describe('tokens', () => {
  it('are 256-bit, base64url, unique, and hashed to 32 bytes', () => {
    const tokens = new Set(Array.from({ length: 1000 }, newToken));
    expect(tokens.size).toBe(1000);
    for (const token of tokens) expect(isWellFormedToken(token)).toBe(true);
    const token = newToken();
    expect(hashToken(token)).toHaveLength(32);
    expect(hashToken(token).equals(hashToken(token))).toBe(true);
    expect(hashToken(token).toString('base64url')).not.toBe(token);
  });

  it.each([undefined, null, '', 'short', `${newToken()}x`, `${newToken().slice(1)}=`, 42])(
    'rejects malformed value %o',
    (value) => expect(isWellFormedToken(value)).toBe(false),
  );
});

describe('deriveKeys', () => {
  it('derives distinct, deterministic 32-byte keys that stay out of serialisation', () => {
    const keys = deriveKeys(FAKE_SESSION_SECRET);
    expect(keys.csrfKey).toHaveLength(32);
    expect(keys.setupCodeKey).toHaveLength(32);
    expect(keys.csrfKey.equals(keys.setupCodeKey)).toBe(false);
    expect(deriveKeys(FAKE_SESSION_SECRET).csrfKey.equals(keys.csrfKey)).toBe(true);
    expect(deriveKeys(`${FAKE_SESSION_SECRET}x`).csrfKey.equals(keys.csrfKey)).toBe(false);
    expect(JSON.stringify(keys)).toBe('{}');
    expect(inspect(keys, { showHidden: true })).not.toContain(keys.csrfKey.toString('hex'));
  });
});

describe('CSRF tokens (SEC-03)', () => {
  const csrf = createCsrf(deriveKeys(FAKE_SESSION_SECRET).csrfKey);
  const otherKey = createCsrf(deriveKeys(`${FAKE_SESSION_SECRET}-other`).csrfKey);
  const preAuthId = newToken();
  const sessionHash = hashToken(newToken());

  it('binds pre-auth tokens to the pre-auth identifier', () => {
    const token = csrf.forPreAuth(preAuthId);
    expect(csrf.matches(token, csrf.forPreAuth(preAuthId))).toBe(true);
    expect(csrf.matches(token, csrf.forPreAuth(newToken()))).toBe(false);
  });

  it('binds session tokens to the session and never matches a pre-auth token', () => {
    const token = csrf.forSession(sessionHash);
    expect(csrf.matches(token, csrf.forSession(sessionHash))).toBe(true);
    expect(csrf.matches(token, csrf.forSession(hashToken(newToken())))).toBe(false);
    expect(csrf.matches(csrf.forPreAuth(preAuthId), token)).toBe(false);
  });

  it('depends on the server secret', () => {
    expect(otherKey.forPreAuth(preAuthId)).not.toBe(csrf.forPreAuth(preAuthId));
  });

  it.each([undefined, null, '', 'x', 123])('rejects presented value %o', (value) => {
    expect(csrf.matches(value, csrf.forPreAuth(preAuthId))).toBe(false);
  });

  it('rejects a tampered token of the same length', () => {
    const token = csrf.forPreAuth(preAuthId);
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    expect(csrf.matches(tampered, token)).toBe(false);
  });
});

describe('cookies', () => {
  it('use __Host- names with Secure in production, plain names in development', () => {
    expect(cookieNames({ secureCookies: true })).toEqual({
      session: '__Host-eventos_session',
      preAuth: '__Host-eventos_pre',
    });
    expect(cookieNames({ secureCookies: false })).toEqual({
      session: 'eventos_session',
      preAuth: 'eventos_pre',
    });
    expect(cookieOptions({ secureCookies: true })).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
  });

  it('reads the first value for an exact name only', () => {
    const header = 'other=1; eventos_session_x=nope; eventos_session=abc; eventos_session=def';
    expect(readCookie(header, 'eventos_session')).toBe('abc');
    expect(readCookie(header, 'missing')).toBeUndefined();
    expect(readCookie(' eventos_pre = v ;', 'eventos_pre')).toBe('v');
    expect(readCookie('novalue; eventos_pre', 'eventos_pre')).toBeUndefined();
    expect(readCookie(undefined, 'eventos_pre')).toBeUndefined();
    expect(readCookie('', 'eventos_pre')).toBeUndefined();
  });
});
