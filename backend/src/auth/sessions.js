// Database-backed sessions (SEC-01, D1, D5) using the `sessions` table from migration 007.
// The session token lives only in the browser's cookie; the database holds its SHA-256 hash.
import { SESSION_ABSOLUTE_MS, SESSION_IDLE_MS, SESSION_TOUCH_INTERVAL_MS } from './config.js';
import { hashToken, isWellFormedToken, newToken } from './tokens.js';

// `db` is a function returning the Knex instance, so nothing connects until first use.
// `now` is injectable so tests can move the clock; all session times come from it.
export function createSessionStore({ db, now = () => new Date() }) {
  return Object.freeze({
    async create(userId, { trx } = {}) {
      const token = newToken();
      const tokenHash = hashToken(token);
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + SESSION_ABSOLUTE_MS);
      await (trx ?? db())('sessions').insert({
        token_hash: tokenHash,
        user_id: userId,
        created_at: createdAt,
        last_seen_at: createdAt,
        expires_at: expiresAt,
      });
      return { token, tokenHash, userId, expiresAt };
    },

    // Returns the live session for a cookie value, or null. A session is live only if it is
    // within its absolute and idle limits, its user is active, and (for gate staff) the
    // account has completed one-time setup. Checked on every request, so deactivation and
    // revocation take effect immediately.
    async find(token) {
      if (!isWellFormedToken(token)) return null;
      const tokenHash = hashToken(token);
      const at = now();
      const knex = db();
      const row = await knex('sessions as s')
        .join('users as u', 'u.id', 's.user_id')
        .where('s.token_hash', tokenHash)
        .andWhere('s.expires_at', '>', at)
        .andWhere('s.last_seen_at', '>', new Date(at.getTime() - SESSION_IDLE_MS))
        .andWhere('u.is_active', true)
        .andWhere((q) =>
          q
            .whereNotIn('u.role', ['gate_staff', 'sub_organiser'])
            .orWhereExists(
              knex('account_setup_codes as c')
                .select(knex.raw('1'))
                .whereRaw('c.user_id = u.id')
                .whereNotNull('c.used_at'),
            ),
        )
        .first('s.user_id', 's.last_seen_at', 's.expires_at', 'u.role');
      if (!row) return null;

      // Record activity at most once a minute, to keep writes cheap.
      if (at.getTime() - row.last_seen_at.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
        await knex('sessions')
          .where({ token_hash: tokenHash })
          .andWhere('last_seen_at', '<', at)
          .update({ last_seen_at: at });
      }
      return { tokenHash, userId: row.user_id, role: row.role, expiresAt: row.expires_at };
    },

    async destroy(tokenHash, { trx } = {}) {
      return (trx ?? db())('sessions').where({ token_hash: tokenHash }).del();
    },

    // Deletes the session a raw cookie value refers to, whoever it belongs to.
    async destroyByToken(token, { trx } = {}) {
      if (!isWellFormedToken(token)) return 0;
      return (trx ?? db())('sessions')
        .where({ token_hash: hashToken(token) })
        .del();
    },

    async destroyAllForUser(userId, { trx } = {}) {
      return (trx ?? db())('sessions').where({ user_id: userId }).del();
    },

    async purgeExpired() {
      const at = now();
      return db()('sessions')
        .where('expires_at', '<=', at)
        .orWhere('last_seen_at', '<=', new Date(at.getTime() - SESSION_IDLE_MS))
        .del();
    },
  });
}
