// Strict request schemas for organiser-managed gate staff (FR-03, D4). There is no role or
// password field: the role is always gate_staff and the password is set by the staff
// member through one-time setup.
import { z } from 'zod';
import { emailSchema, fullNameSchema, phoneSchema } from '../auth/auth.schemas.js';

export const createStaffSchema = z.strictObject({
  email: emailSchema,
  fullName: fullNameSchema,
  phone: phoneSchema.optional(),
});

export const staffIdSchema = z.uuid();

// Reissuing a setup code takes no input besides the staff id in the path.
export const reissueSchema = z.strictObject({});
