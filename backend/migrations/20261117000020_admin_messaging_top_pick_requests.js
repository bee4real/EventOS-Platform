// 020 — demo-feedback round 3 (approved by the project owner, 2026-11-17):
//
//   * Organiser ↔ administrator messaging: a conversation of kind 'admin' belongs to no event
//     (event_id NULL) and to one organiser account (participant_id); any administrator may
//     answer. One such conversation per organiser. Messages may now be sent by 'admin'.
//   * Message status ticks: conversation_reads.last_delivered_id records how far an account's
//     app has fetched a conversation (delivered); last_read_id stays "seen". Delivered is
//     never behind read.
//   * Administrators invite administrators (reverses FB-25's CLI-only rule): an admin-created
//     setup code may now create an 'admin' account.
//   * Top Picks requests: an organiser asks for one of its events to be considered; an
//     administrator accepts (the event joins Top Picks) or declines with a note. One pending
//     request per event; reviewed requests never change.

const ANALYTICS_ROLE = 'eventos_analytics_ro';
const TABLES = ['top_pick_requests'];

export async function up(knex) {
  await knex.raw(`
    -- Admin conversations ------------------------------------------------------------------
    ALTER TABLE conversations ALTER COLUMN event_id DROP NOT NULL;
    ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_event_required;
    ALTER TABLE conversations DROP CONSTRAINT conversations_kind_check;
    ALTER TABLE conversations ADD CONSTRAINT conversations_kind_check
      CHECK (kind IN ('attendee', 'staff', 'admin'));
    ALTER TABLE conversations ADD CONSTRAINT conversations_event_by_kind
      CHECK ((kind = 'admin') = (event_id IS NULL));
    CREATE UNIQUE INDEX conversations_one_admin_per_participant ON conversations (participant_id)
      WHERE kind = 'admin';

    ALTER TABLE messages DROP CONSTRAINT messages_sender_role_check;
    ALTER TABLE messages ADD CONSTRAINT messages_sender_role_check
      CHECK (sender_role IN ('organiser', 'sub_organiser', 'attendee', 'gate_staff', 'admin'));

    -- Delivered ticks ----------------------------------------------------------------------
    ALTER TABLE conversation_reads ADD COLUMN last_delivered_id bigint NOT NULL DEFAULT 0;
    UPDATE conversation_reads SET last_delivered_id = last_read_id;
    ALTER TABLE conversation_reads ADD CONSTRAINT conversation_reads_delivered_not_behind
      CHECK (last_delivered_id >= last_read_id);

    -- Administrators invite administrators ---------------------------------------------------
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_user_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_user_role_check
      CHECK (user_role IN ('gate_staff', 'sub_organiser', 'organiser', 'attendee', 'admin'));
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_role_pairs;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_role_pairs CHECK (
      (creator_role = 'organiser' AND user_role IN ('gate_staff', 'sub_organiser'))
      OR (creator_role = 'admin' AND user_role IN ('organiser', 'admin'))
      OR (creator_role = 'gate_staff' AND user_role = 'attendee'));

    -- Top Picks requests --------------------------------------------------------------------
    CREATE TABLE top_pick_requests (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id      uuid NOT NULL,
      organiser_id  uuid NOT NULL,
      requested_by  uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      note          text CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
      status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
      reviewed_by   uuid,
      reviewer_role text CHECK (reviewer_role = 'admin'),
      reviewed_at   timestamptz,
      decision_note text CHECK (length(btrim(decision_note)) BETWEEN 1 AND 1000),
      created_at    timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT top_pick_requests_event_fk FOREIGN KEY (event_id, organiser_id)
        REFERENCES events (id, organiser_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT top_pick_requests_reviewer_fk FOREIGN KEY (reviewed_by, reviewer_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT top_pick_requests_review CHECK (
        (status = 'pending') = (reviewed_at IS NULL)
        AND (reviewed_at IS NULL) = (reviewed_by IS NULL))
    );
    CREATE UNIQUE INDEX top_pick_requests_one_pending_key ON top_pick_requests (event_id)
      WHERE status = 'pending';
    CREATE INDEX top_pick_requests_status_idx ON top_pick_requests (status, created_at);
    CREATE INDEX top_pick_requests_organiser_idx ON top_pick_requests (organiser_id, created_at DESC);

    CREATE FUNCTION top_pick_requests_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'pending' THEN
          RAISE EXCEPTION 'A new request is pending' USING ERRCODE = 'check_violation';
        END IF;
        NEW.created_at := now();
        RETURN NEW;
      END IF;
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'A reviewed request cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.organiser_id IS DISTINCT FROM OLD.organiser_id
         OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
         OR NEW.note IS DISTINCT FROM OLD.note
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'A request''s details cannot change' USING ERRCODE = 'check_violation';
      END IF;
      NEW.reviewed_at := now();
      RETURN NEW;
    END $$;
    CREATE TRIGGER top_pick_requests_guard BEFORE INSERT OR UPDATE ON top_pick_requests
      FOR EACH ROW EXECUTE FUNCTION top_pick_requests_guard();
    CREATE TRIGGER top_pick_requests_forbid_delete BEFORE DELETE ON top_pick_requests
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();

    REVOKE ALL ON ${TABLES.join(', ')} FROM PUBLIC;
  `);
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON ${TABLES.join(', ')} FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

// Forward-only in production; `down` exists only for the test suite. Admin conversations and
// messages are append-only, so the earlier rules come back NOT VALID (as migration 013's down
// does). Admin setup codes cannot exist before 020 at all, and migration 013 re-validates the
// setup-code roles when it is re-applied, so they are removed here (test databases only).
export async function down(knex) {
  await knex.raw(`
    ALTER TABLE account_setup_codes DISABLE TRIGGER account_setup_codes_forbid_delete;
    DELETE FROM account_setup_codes WHERE user_role = 'admin';
    ALTER TABLE account_setup_codes ENABLE TRIGGER account_setup_codes_forbid_delete;
    DROP TABLE top_pick_requests;
    DROP FUNCTION top_pick_requests_guard();
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_role_pairs;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_role_pairs CHECK (
      (creator_role = 'organiser' AND user_role IN ('gate_staff', 'sub_organiser'))
      OR (creator_role = 'admin' AND user_role = 'organiser')
      OR (creator_role = 'gate_staff' AND user_role = 'attendee')) NOT VALID;
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_user_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_user_role_check
      CHECK (user_role IN ('gate_staff', 'sub_organiser', 'organiser', 'attendee')) NOT VALID;
    ALTER TABLE conversation_reads DROP COLUMN last_delivered_id;
    ALTER TABLE messages DROP CONSTRAINT messages_sender_role_check;
    ALTER TABLE messages ADD CONSTRAINT messages_sender_role_check
      CHECK (sender_role IN ('organiser', 'sub_organiser', 'attendee', 'gate_staff')) NOT VALID;
    DROP INDEX conversations_one_admin_per_participant;
    ALTER TABLE conversations DROP CONSTRAINT conversations_event_by_kind;
    ALTER TABLE conversations DROP CONSTRAINT conversations_kind_check;
    ALTER TABLE conversations ADD CONSTRAINT conversations_kind_check
      CHECK (kind IN ('attendee', 'staff')) NOT VALID;
    ALTER TABLE conversations ADD CONSTRAINT conversations_event_required
      CHECK (event_id IS NOT NULL) NOT VALID;
  `);
}
