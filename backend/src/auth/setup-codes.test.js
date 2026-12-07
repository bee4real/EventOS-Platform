import { describe, expect, it } from 'vitest';
import { deriveKeys } from './keys.js';
import {
  createSetupCodeHasher,
  formatSetupCode,
  generateSetupCode,
  normalizeSetupCode,
} from './setup-codes.js';
import { FAKE_SESSION_SECRET } from '../../test/support/auth.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

describe('setup codes (D4)', () => {
  it('are 20 Crockford base32 characters (100 bits), unique, shown in groups of four', () => {
    const codes = new Set(Array.from({ length: 2000 }, generateSetupCode));
    expect(codes.size).toBe(2000);
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{20}$/);
    const code = generateSetupCode();
    expect(formatSetupCode(code)).toMatch(/^([0-9A-Z]{4}-){4}[0-9A-Z]{4}$/);
    expect(formatSetupCode(code).replace(/-/g, '')).toBe(code);
  });

  it('use every symbol of the alphabet (no bias towards a subset)', () => {
    const seen = new Set([...Array.from({ length: 500 }, generateSetupCode).join('')]);
    expect([...seen].sort().join('')).toBe(ALPHABET);
  });

  it('normalise typed input: case, spaces, dashes and confusable letters', () => {
    const code = 'ABCD0123EFGH4567JKMN';
    expect(normalizeSetupCode('abcd-0123-efgh-4567-jkmn')).toBe(code);
    expect(normalizeSetupCode(' ABCD 0123 EFGH 4567 JKMN ')).toBe(code);
    expect(normalizeSetupCode('ABCDO123EFGH4567JKMN')).toBe(code); // O -> 0
    expect(normalizeSetupCode('ABCD0I23EFGH4567JKMN')).toBe('ABCD0123EFGH4567JKMN'); // I -> 1
    expect(normalizeSetupCode('ABCD0l23EFGH4567JKMN')).toBe('ABCD0123EFGH4567JKMN'); // l -> 1
  });

  it.each([
    undefined,
    '',
    'ABCD-0123-EFGH-4567', // too short
    'ABCD-0123-EFGH-4567-JKMNP', // too long
    'ABCD-0123-EFGH-4567-JKMU', // U is not in the alphabet
    'ABCD_0123_EFGH_4567_JKMN',
    'x'.repeat(65),
  ])('reject %j', (input) => {
    expect(normalizeSetupCode(input)).toBeNull();
  });

  it('hash to 32 bytes with a key derived from the server secret', () => {
    const hash = createSetupCodeHasher(deriveKeys(FAKE_SESSION_SECRET).setupCodeKey);
    const other = createSetupCodeHasher(deriveKeys(`${FAKE_SESSION_SECRET}x`).setupCodeKey);
    const code = generateSetupCode();
    expect(hash(code)).toHaveLength(32);
    expect(hash(code).equals(hash(code))).toBe(true);
    expect(hash(code).equals(other(code))).toBe(false);
    expect(hash(code).toString('utf8')).not.toContain(code);
  });
});
