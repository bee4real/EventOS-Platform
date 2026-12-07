import { describe, expect, it } from 'vitest';
import { loginSchema, passwordChangeSchema, registerSchema } from './auth.schemas.js';

const valid = {
  email: '  Wanjiku.Test@Example.TEST ',
  password: 'twelve chars',
  fullName: '  Wanjiku Test ',
};

describe('registerSchema (FR-01, ST-04)', () => {
  it('normalises email and name', () => {
    expect(registerSchema.parse(valid)).toEqual({
      email: 'wanjiku.test@example.test',
      password: 'twelve chars',
      fullName: 'Wanjiku Test',
    });
    expect(registerSchema.parse({ ...valid, phone: '+254700000001' }).phone).toBe('+254700000001');
  });

  it.each([
    ['a role', { role: 'organiser' }],
    ['a role in another casing', { Role: 'organiser' }],
    ['an admin flag', { isAdmin: true }],
    ['an is_active flag', { is_active: true }],
  ])('rejects %s', (_label, extra) => {
    const result = registerSchema.safeParse({ ...valid, ...extra });
    expect(result.success).toBe(false);
    expect(result.error.issues[0].code).toBe('unrecognized_keys');
  });

  it.each([
    ['11-character password', { password: 'x'.repeat(11) }],
    ['129-character password', { password: 'x'.repeat(129) }],
    ['invalid email', { email: 'not-an-email' }],
    ['blank name', { fullName: '   ' }],
    ['121-character name', { fullName: 'x'.repeat(121) }],
    ['invalid phone', { phone: '0700-000-001' }],
    ['non-string password', { password: 123456789012 }],
  ])('rejects %s', (_label, change) => {
    expect(registerSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });

  it('counts password length in characters, not bytes', () => {
    const emoji = '🔒'.repeat(12); // 12 characters, 24 UTF-16 units
    expect(registerSchema.safeParse({ ...valid, password: emoji }).success).toBe(true);
    expect(registerSchema.safeParse({ ...valid, password: '🔒'.repeat(129) }).success).toBe(false);
  });
});

describe('loginSchema', () => {
  it('accepts any non-empty password and rejects unknown fields', () => {
    expect(loginSchema.parse({ email: 'A@B.TEST', password: 'x' })).toEqual({
      email: 'a@b.test',
      password: 'x',
    });
    expect(loginSchema.safeParse({ email: 'a@b.test', password: '' }).success).toBe(false);
    expect(
      loginSchema.safeParse({ email: 'a@b.test', password: 'x', role: 'organiser' }).success,
    ).toBe(false);
  });
});

describe('passwordChangeSchema', () => {
  it('requires a different, valid new password', () => {
    const same = passwordChangeSchema.safeParse({
      currentPassword: 'twelve chars',
      newPassword: 'twelve chars',
    });
    expect(same.success).toBe(false);
    expect(same.error.issues[0].path).toEqual(['newPassword']);
    expect(
      passwordChangeSchema.safeParse({ currentPassword: 'old', newPassword: 'short' }).success,
    ).toBe(false);
    expect(
      passwordChangeSchema.safeParse({ currentPassword: 'old', newPassword: 'a new password!' })
        .success,
    ).toBe(true);
  });
});
