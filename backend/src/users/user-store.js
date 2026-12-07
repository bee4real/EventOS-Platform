// Creating user rows, shared by attendee registration, organiser-created gate staff and the
// organiser setup script. The role always comes from the calling code, never from input.
import { HttpError } from '../http/errors.js';

const UNIQUE_VIOLATION = '23505';

export const PUBLIC_USER_COLUMNS = ['id', 'email', 'full_name', 'role'];

export const toPublicUser = (row) => ({
  id: row.id,
  email: row.email,
  fullName: row.full_name,
  role: row.role,
});

// `email` must already be trimmed and lower-cased (see auth.schemas.js). A duplicate email,
// in any casing, becomes 409 email_taken.
export async function insertUser(trx, { role, email, fullName, phone, passwordHash }) {
  try {
    const [row] = await trx('users')
      .insert({
        email,
        full_name: fullName,
        phone: phone ?? null,
        password_hash: passwordHash,
        role,
      })
      .returning(PUBLIC_USER_COLUMNS);
    return toPublicUser(row);
  } catch (error) {
    if (error?.code === UNIQUE_VIOLATION && error.constraint === 'users_email_lower_key') {
      throw new HttpError(409, 'email_taken');
    }
    throw error;
  }
}
