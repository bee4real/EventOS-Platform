// 012 — one-time account recovery codes (Stage 14 phase 2; OPEN-16; R1–R5).
// See docs/analysis/DECISIONS.md. An authentication table: owned by the migration role
// (eventos_app), no access for PUBLIC or the analytics role, append-only apart from being used
// or revoked once. All timestamps come from the database's real clock (clock_timestamp()).
// No "?" characters: knex.raw() would treat them as placeholders (see migration 008).

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE account_recovery_codes (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id        uuid NOT NULL,
      user_role      text NOT NULL CHECK (user_role IN ('organiser', 'gate_staff', 'attendee')),
      -- Issued by an operator (CLI, after offline identity verification) or, for gate staff
      -- only, by the organiser who created that account (R1).
      issued_by_kind text NOT NULL CHECK (issued_by_kind IN ('operator', 'organiser')),
      issued_by      uuid,
      issuer_role    text CHECK (issuer_role = 'organiser'),
      operator_label text CHECK (length(btrim(operator_label)) BETWEEN 1 AND 80),
      code_hash      bytea NOT NULL CHECK (octet_length(code_hash) = 32),   -- HMAC-SHA-256 only
      created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),       -- set by the trigger
      expires_at     timestamptz NOT NULL,                                 -- set by the trigger
      used_at        timestamptz,                                          -- stamped by the trigger
      revoked_at     timestamptz,                                          -- stamped by the trigger
      CONSTRAINT account_recovery_codes_user_fk FOREIGN KEY (user_id, user_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT account_recovery_codes_issuer_fk FOREIGN KEY (issued_by, issuer_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT account_recovery_codes_code_hash_key UNIQUE (code_hash),
      CONSTRAINT account_recovery_codes_issuer CHECK (
        (issued_by_kind = 'operator' AND issued_by IS NULL AND issuer_role IS NULL
           AND operator_label IS NOT NULL)
        OR (issued_by_kind = 'organiser' AND issued_by IS NOT NULL AND issuer_role = 'organiser'
           AND operator_label IS NULL AND user_role = 'gate_staff')),
      -- R2: 1 hour from an operator, 24 hours from an organiser (the trigger sets exactly this).
      CONSTRAINT account_recovery_codes_lifetime CHECK (
        expires_at > created_at AND expires_at <= created_at + CASE issued_by_kind
          WHEN 'operator' THEN interval '1 hour' ELSE interval '24 hours' END),
      CONSTRAINT account_recovery_codes_used_or_revoked CHECK (used_at IS NULL OR revoked_at IS NULL),
      CONSTRAINT account_recovery_codes_used_in_time
        CHECK (used_at IS NULL OR (used_at >= created_at AND used_at < expires_at)),
      CONSTRAINT account_recovery_codes_revoked_after_created
        CHECK (revoked_at IS NULL OR revoked_at >= created_at)
    );

    -- At most one outstanding code per account (issuing a new one revokes the old one).
    CREATE UNIQUE INDEX account_recovery_codes_one_active_key ON account_recovery_codes (user_id)
      WHERE used_at IS NULL AND revoked_at IS NULL;
    CREATE INDEX account_recovery_codes_issued_by_idx ON account_recovery_codes (issued_by)
      WHERE issued_by IS NOT NULL;

    -- Business-rule refusals use dedicated SQLSTATEs (class RC, implementation-defined and
    -- unused by PostgreSQL) so callers can tell them apart without parsing messages:
    --   RC001 account inactive or missing      RC002 gate staff setup not complete
    --   RC003 R1: organiser did not create it  RC004 R1: assignments not exclusive to organiser
    --   RC005 code used at or after expiry
    -- Misuse (pre-used codes, changing fixed columns, using/revoking twice) stays 23514.
    CREATE FUNCTION account_recovery_codes_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      -- One reading of the real clock per row, so related timestamps agree exactly.
      v_now timestamptz := clock_timestamp();
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.used_at IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
          RAISE EXCEPTION 'A new recovery code cannot already be used or revoked'
            USING ERRCODE = 'check_violation';
        END IF;
        NEW.created_at := v_now;
        NEW.expires_at := v_now + CASE NEW.issued_by_kind
          WHEN 'operator' THEN interval '1 hour' ELSE interval '24 hours' END;

        -- Serialise per account with issuance, redemption and staff assignment (which holds
        -- FOR SHARE on the same row): lock the account first.
        PERFORM 1 FROM users WHERE id = NEW.user_id AND is_active FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Recovery codes are only for active accounts'
            USING ERRCODE = 'RC001';
        END IF;
        -- Gate staff who have not finished setup use their setup code instead (SEC-10).
        IF NEW.user_role = 'gate_staff' AND NOT EXISTS (
             SELECT 1 FROM account_setup_codes WHERE user_id = NEW.user_id AND used_at IS NOT NULL) THEN
          RAISE EXCEPTION 'This gate staff account has not been set up yet'
            USING ERRCODE = 'RC002';
        END IF;
        -- R1: an organiser only for gate staff they created, whose active assignments are all
        -- to that organiser's events (and there is at least one).
        IF NEW.issued_by_kind = 'organiser' THEN
          IF NOT EXISTS (SELECT 1 FROM account_setup_codes
                          WHERE user_id = NEW.user_id AND created_by = NEW.issued_by) THEN
            RAISE EXCEPTION 'Organisers can issue recovery codes only for gate staff they created'
              USING ERRCODE = 'RC003';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM event_staff s JOIN events e ON e.id = s.event_id
                          WHERE s.staff_user_id = NEW.user_id AND s.revoked_at IS NULL
                            AND e.organiser_id = NEW.issued_by)
             OR EXISTS (SELECT 1 FROM event_staff s JOIN events e ON e.id = s.event_id
                         WHERE s.staff_user_id = NEW.user_id AND s.revoked_at IS NULL
                           AND e.organiser_id <> NEW.issued_by) THEN
            RAISE EXCEPTION 'Organisers can issue recovery codes only for gate staff working only on their events'
              USING ERRCODE = 'RC004';
          END IF;
        END IF;
        RETURN NEW;
      END IF;

      -- UPDATE: only used_at or revoked_at may change, once.
      IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
         OR NEW.user_role IS DISTINCT FROM OLD.user_role
         OR NEW.issued_by_kind IS DISTINCT FROM OLD.issued_by_kind
         OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
         OR NEW.issuer_role IS DISTINCT FROM OLD.issuer_role
         OR NEW.operator_label IS DISTINCT FROM OLD.operator_label
         OR NEW.code_hash IS DISTINCT FROM OLD.code_hash
         OR NEW.created_at IS DISTINCT FROM OLD.created_at
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'Recovery codes cannot be changed, only used or revoked'
          USING ERRCODE = 'check_violation';
      END IF;
      IF (OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL)
         AND (NEW.used_at IS DISTINCT FROM OLD.used_at OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
        RAISE EXCEPTION 'A recovery code can be used or revoked only once'
          USING ERRCODE = 'check_violation';
      END IF;
      -- A use is stamped with the real clock and refused at or after expiry.
      IF NEW.used_at IS DISTINCT FROM OLD.used_at THEN
        IF v_now >= OLD.expires_at THEN
          RAISE EXCEPTION 'This recovery code has expired' USING ERRCODE = 'RC005';
        END IF;
        NEW.used_at := v_now;
      END IF;
      IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN NEW.revoked_at := v_now; END IF;
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION account_recovery_codes_guard() FROM PUBLIC;

    CREATE TRIGGER account_recovery_codes_guard BEFORE INSERT OR UPDATE ON account_recovery_codes
      FOR EACH ROW EXECUTE FUNCTION account_recovery_codes_guard();
    CREATE TRIGGER account_recovery_codes_forbid_delete BEFORE DELETE ON account_recovery_codes
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER account_recovery_codes_forbid_truncate BEFORE TRUNCATE ON account_recovery_codes
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- Authentication-table convention (migration 007): the owner (eventos_app) keeps its owner
    -- privileges; nobody else, including PUBLIC and eventos_analytics_ro, gets anything.
    REVOKE ALL ON account_recovery_codes FROM PUBLIC;
  `);
}

export async function down(knex) {
  await knex.raw(`
    -- Table first: removes its triggers, indexes and foreign keys, which frees the function.
    DROP TABLE account_recovery_codes;
    DROP FUNCTION account_recovery_codes_guard();
    -- forbid_delete() and forbid_truncate() belong to migration 001 and are kept.
  `);
}
