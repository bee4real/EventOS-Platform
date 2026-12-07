// 007 — database-backed sessions and one-time gate-staff setup codes.
// See docs/analysis/DECISIONS.md (SEC-01, SEC-02, ACC-01, ACC-03; auth plan D1, D4, D5, A1).
//
// Neither table ever holds a secret in a usable form: session tokens and setup codes are
// stored only as 32-byte hashes (SHA-256 / HMAC-SHA-256) computed by the backend.

// The read-only role created by backend/db/setup/dev-database-setup.sql. It must never read
// these tables (they are not analytics data). Skipped if the role does not exist.
const ANALYTICS_ROLE = 'eventos_analytics_ro';
const TABLES = ['sessions', 'account_setup_codes'];

export async function up(knex) {
  await knex.raw(`
    -- SEC-01: server-side sessions. One row per logged-in browser; deleted on logout,
    -- password change and expiry. Idle expiry (2 h) is checked by the backend against
    -- last_seen_at; the 12 h absolute limit is also enforced here.
    CREATE TABLE sessions (
      token_hash   bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
      user_id      uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      created_at   timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      expires_at   timestamptz NOT NULL,
      CONSTRAINT sessions_absolute_limit
        CHECK (expires_at > created_at AND expires_at <= created_at + interval '12 hours'),
      CONSTRAINT sessions_seen_within_lifetime
        CHECK (last_seen_at >= created_at AND last_seen_at <= expires_at)
    );

    CREATE INDEX sessions_user_idx ON sessions (user_id);
    CREATE INDEX sessions_expires_idx ON sessions (expires_at);

    -- Only last_seen_at may change; a session is never re-pointed or extended.
    CREATE FUNCTION sessions_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.token_hash IS DISTINCT FROM OLD.token_hash
         OR NEW.user_id IS DISTINCT FROM OLD.user_id
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'Only a session''s last_seen_at can change' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER sessions_guard_update BEFORE UPDATE ON sessions
      FOR EACH ROW EXECUTE FUNCTION sessions_guard_update();

    -- D4: one-time setup codes for gate-staff accounts created by an organiser. A code is
    -- never a password: it can only be exchanged once for a password the staff member
    -- chooses. Rows are an audit trail (never deleted); a code moves from active to used
    -- or revoked exactly once.
    CREATE TABLE account_setup_codes (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id      uuid NOT NULL,
      user_role    text NOT NULL DEFAULT 'gate_staff' CHECK (user_role = 'gate_staff'),
      created_by   uuid NOT NULL,
      creator_role text NOT NULL DEFAULT 'organiser' CHECK (creator_role = 'organiser'),
      code_hash    bytea NOT NULL CHECK (octet_length(code_hash) = 32),
      created_at   timestamptz NOT NULL DEFAULT now(),
      expires_at   timestamptz NOT NULL,
      used_at      timestamptz,
      revoked_at   timestamptz,
      -- Only gate staff accounts get setup codes, and only organisers issue them.
      CONSTRAINT account_setup_codes_user_fk FOREIGN KEY (user_id, user_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT account_setup_codes_creator_fk FOREIGN KEY (created_by, creator_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT account_setup_codes_code_hash_key UNIQUE (code_hash),
      -- A1: valid for at most 72 hours.
      CONSTRAINT account_setup_codes_lifetime
        CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),
      CONSTRAINT account_setup_codes_used_or_revoked
        CHECK (used_at IS NULL OR revoked_at IS NULL),
      -- A code can only be used before it expires.
      CONSTRAINT account_setup_codes_used_in_time
        CHECK (used_at IS NULL OR (used_at >= created_at AND used_at < expires_at)),
      CONSTRAINT account_setup_codes_revoked_after_created
        CHECK (revoked_at IS NULL OR revoked_at >= created_at)
    );

    -- At most one outstanding code per account (issuing a new one revokes the old one).
    CREATE UNIQUE INDEX account_setup_codes_one_active_key ON account_setup_codes (user_id)
      WHERE used_at IS NULL AND revoked_at IS NULL;
    -- Setup happens once per account.
    CREATE UNIQUE INDEX account_setup_codes_one_used_key ON account_setup_codes (user_id)
      WHERE used_at IS NOT NULL;
    CREATE INDEX account_setup_codes_created_by_idx ON account_setup_codes (created_by);

    CREATE FUNCTION account_setup_codes_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.used_at IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
          RAISE EXCEPTION 'A new setup code cannot already be used or revoked'
            USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (SELECT 1 FROM account_setup_codes
                    WHERE user_id = NEW.user_id AND used_at IS NOT NULL) THEN
          RAISE EXCEPTION 'This account has already been set up' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.user_id IS DISTINCT FROM OLD.user_id
         OR NEW.user_role IS DISTINCT FROM OLD.user_role
         OR NEW.created_by IS DISTINCT FROM OLD.created_by
         OR NEW.creator_role IS DISTINCT FROM OLD.creator_role
         OR NEW.code_hash IS DISTINCT FROM OLD.code_hash
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'Setup codes cannot be changed, only used or revoked'
          USING ERRCODE = 'check_violation';
      END IF;
      IF (OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL)
         AND (NEW.used_at IS DISTINCT FROM OLD.used_at
              OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
        RAISE EXCEPTION 'A setup code can be used or revoked only once'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER account_setup_codes_guard BEFORE INSERT OR UPDATE ON account_setup_codes
      FOR EACH ROW EXECUTE FUNCTION account_setup_codes_guard();
    CREATE TRIGGER account_setup_codes_forbid_delete BEFORE DELETE ON account_setup_codes
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER account_setup_codes_forbid_truncate BEFORE TRUNCATE ON account_setup_codes
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    REVOKE ALL ON sessions, account_setup_codes FROM PUBLIC;
  `);

  // DO blocks cannot take bind parameters; ANALYTICS_ROLE and TABLES are fixed constants
  // defined in this file (never user input), so they are written into the statement.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON ${TABLES.join(', ')} FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP TABLE account_setup_codes;
    DROP FUNCTION account_setup_codes_guard();
    DROP TABLE sessions;
    DROP FUNCTION sessions_guard_update();
  `);
}
