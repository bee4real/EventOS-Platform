// Organiser accounts are created during setup by the CLI script (ACC-01, D3) or, since the
// demo feedback (FB-25), by an administrator approving an application. Administrator
// accounts are created only by the CLI script scripts/create-admin.js.
import { z } from 'zod';
import { emailSchema, fullNameSchema, newPasswordSchema } from '../auth/auth.schemas.js';
import { hashPassword } from '../auth/password.js';
import { insertUser } from './user-store.js';

export const organiserAccountSchema = z.strictObject({
  email: emailSchema,
  fullName: fullNameSchema,
  password: newPasswordSchema,
});

// `input` must already be validated with organiserAccountSchema. Throws HttpError 409
// (email_taken) when the email is in use.
export async function createAccount(db, { email, fullName, password }, role) {
  if (!['organiser', 'admin'].includes(role)) throw new Error('unsupported role');
  const passwordHash = await hashPassword(password);
  return db.transaction((trx) => insertUser(trx, { role, email, fullName, passwordHash }));
}

export const createOrganiserAccount = (db, input) => createAccount(db, input, 'organiser');
