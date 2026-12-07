// Strict request schemas for the authentication routes (ST-04). Unknown fields, including
// any attempt to send a `role`, are rejected: public registration can only create attendees.
import { z } from 'zod';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './password.js';

// Length in Unicode code points (what a person counts), not UTF-16 units.
const codePoints = (value) => [...value].length;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, { error: 'must be at most 254 characters' })
  .pipe(z.email({ error: 'must be a valid email address' }));

// D5: new passwords are 12–128 characters. No composition rules (NIST SP 800-63B).
export const newPasswordSchema = z
  .string()
  .max(PASSWORD_MAX_LENGTH * 4, { error: 'is too long', abort: true })
  .refine((v) => codePoints(v) >= PASSWORD_MIN_LENGTH, {
    error: `must be at least ${PASSWORD_MIN_LENGTH} characters`,
  })
  .refine((v) => codePoints(v) <= PASSWORD_MAX_LENGTH, {
    error: `must be at most ${PASSWORD_MAX_LENGTH} characters`,
  });

// Passwords being checked (not set) only need to be present and bounded; their length rules
// are never revealed or enforced here.
const presentedPasswordSchema = z
  .string()
  .min(1, { error: 'is required' })
  .max(PASSWORD_MAX_LENGTH * 4, { error: 'is too long' });

export const fullNameSchema = z
  .string()
  .trim()
  .min(1, { error: 'is required' })
  .max(120, { error: 'must be at most 120 characters' });

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9]{9,15}$/, { error: 'must be 9–15 digits, optionally starting with +' });

export const registerSchema = z.strictObject({
  email: emailSchema,
  password: newPasswordSchema,
  fullName: fullNameSchema,
  phone: phoneSchema.optional(),
});

// Gate-staff one-time setup (plan v2 §2). The code's format is checked by the service so
// that a malformed code fails exactly like a wrong one.
export const staffSetupSchema = z.strictObject({
  email: emailSchema,
  setupCode: z.string().min(1, { error: 'is required' }).max(64, { error: 'is too long' }),
  newPassword: newPasswordSchema,
});

// Account recovery (Stage 14 phase 2). Like setup, the code's format is checked by the
// service so that a malformed code fails exactly like a wrong one.
export const accountResetSchema = z.strictObject({
  email: emailSchema,
  recoveryCode: z.string().min(1, { error: 'is required' }).max(64, { error: 'is too long' }),
  newPassword: newPasswordSchema,
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: presentedPasswordSchema,
});

export const passwordChangeSchema = z
  .strictObject({
    currentPassword: presentedPasswordSchema,
    newPassword: newPasswordSchema,
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    error: 'must be different from the current password',
    path: ['newPassword'],
  });

// Logout takes no input.
export const emptySchema = z.strictObject({});
