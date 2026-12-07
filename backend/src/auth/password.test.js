import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';
import {
  createUnusablePasswordHash,
  hashPassword,
  passwordNeedsRehash,
  verifyAgainstDummyHash,
  verifyPassword,
} from './password.js';

const PASSWORD = 'correct horse battery staple';

describe('password hashing (SEC-02, D2)', () => {
  it('hashes with Argon2id and the OWASP parameters, salted per hash', async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,p=1,t=2\$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain(PASSWORD);
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hashPassword(PASSWORD);
    expect(await verifyPassword(hash, PASSWORD)).toBe(true);
    expect(await verifyPassword(hash, `${PASSWORD} `)).toBe(false);
    expect(await verifyPassword(hash, '')).toBe(false);
  });

  it('fails closed for malformed hashes and inputs instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', PASSWORD)).toBe(false);
    expect(await verifyPassword(null, PASSWORD)).toBe(false);
    expect(await verifyPassword(await hashPassword(PASSWORD), undefined)).toBe(false);
    expect(await verifyPassword(await hashPassword(PASSWORD), 'x'.repeat(10_000))).toBe(false);
  });

  it('refuses to hash non-strings and oversized inputs', async () => {
    await expect(hashPassword(undefined)).rejects.toThrow(TypeError);
    await expect(hashPassword('x'.repeat(10_000))).rejects.toThrow(TypeError);
  });

  it('flags hashes that need upgrading: other variants or weaker costs', async () => {
    expect(passwordNeedsRehash(await hashPassword(PASSWORD))).toBe(false);
    const weaker = await argon2.hash(PASSWORD, { type: argon2.argon2id, memoryCost: 8192 });
    expect(passwordNeedsRehash(weaker)).toBe(true);
    const argon2i = await argon2.hash(PASSWORD, {
      type: argon2.argon2i,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    expect(passwordNeedsRehash(argon2i)).toBe(true);
    expect(passwordNeedsRehash('garbage')).toBe(true);
  });

  it('creates unusable hashes that no password matches', async () => {
    const hash = await createUnusablePasswordHash();
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(hash, PASSWORD)).toBe(false);
    expect(await verifyPassword(hash, '')).toBe(false);
  });

  it('spends real Argon2 work on unknown accounts and always returns false', async () => {
    expect(await verifyAgainstDummyHash(PASSWORD)).toBe(false);
    expect(await verifyAgainstDummyHash(PASSWORD)).toBe(false);
  });
});
