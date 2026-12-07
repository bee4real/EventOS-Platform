// Account and credential operations for the authentication routes (FR-01, ST-01).
// Never returns password hashes; callers get the public user shape only.
import { passwordNeedsRehash, verifyAgainstDummyHash, verifyPassword } from './password.js';
import {
  insertUser,
  PUBLIC_USER_COLUMNS as PUBLIC_COLUMNS,
  toPublicUser,
} from '../users/user-store.js';

export function createAuthService({ db }) {
  // Gate staff count as set up once a setup code has been used (plan v2 §2).
  const setupCompleteSql = `(u.role NOT IN ('gate_staff', 'sub_organiser') OR EXISTS (
      SELECT 1 FROM account_setup_codes c WHERE c.user_id = u.id AND c.used_at IS NOT NULL
    )) AS setup_complete`;

  return Object.freeze({
    async findActiveUser(userId) {
      const row = await db()('users').where({ id: userId, is_active: true }).first(PUBLIC_COLUMNS);
      return row ? toPublicUser(row) : null;
    },

    // Public registration: always an attendee. `email` is already trimmed and lower-cased.
    createAttendee(trx, { email, fullName, phone, passwordHash }) {
      return insertUser(trx, { role: 'attendee', email, fullName, phone, passwordHash });
    },

    // Returns { user, needsRehash } for valid credentials of a usable account, otherwise
    // null. Unknown email, wrong password, inactive account and unfinished gate-staff setup
    // all look the same to the caller, and every path does the same Argon2 work.
    async authenticate(email, password) {
      const knex = db();
      const row = await knex('users as u')
        .whereRaw('lower(u.email) = ?', [email])
        .first(
          'u.id',
          'u.email',
          'u.full_name',
          'u.role',
          'u.is_active',
          'u.password_hash',
          knex.raw(setupCompleteSql),
        );
      if (!row) return verifyAgainstDummyHash(password).then(() => null);
      const valid = await verifyPassword(row.password_hash, password);
      if (!valid || !row.is_active || !row.setup_complete) return null;
      return { user: toPublicUser(row), needsRehash: passwordNeedsRehash(row.password_hash) };
    },

    // For password change: the signed-in user's email (rate-limit key) and current hash.
    async findCredentials(userId) {
      const row = await db()('users')
        .where({ id: userId, is_active: true })
        .first('email', 'password_hash');
      return row ? { email: row.email.toLowerCase(), passwordHash: row.password_hash } : null;
    },

    async updatePasswordHash(trx, userId, passwordHash) {
      await trx('users').where({ id: userId }).update({ password_hash: passwordHash });
    },
  });
}
