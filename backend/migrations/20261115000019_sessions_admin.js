// 019 — demo-feedback phase 6: multi-session events (FB-24) and the Administrator's
// organiser applications and Top Picks (FB-25). See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8.
//
// FB-24 conflict rules, enforced by triggers with the event row locked:
//   - a session lies within the event's start and end;
//   - two sessions of an event cannot overlap in the same room (case-insensitive);
//   - a gate staff member cannot be allocated to two overlapping sessions, and only while
//     actively assigned to the event.
// FB-25: applications are public (no account needed) and become an organiser account only when
// an administrator approves them. Administrator accounts are never created through the API.

const ANALYTICS_ROLE = 'eventos_analytics_ro';
const TABLES = ['event_sessions', 'session_staff', 'organiser_applications', 'top_picks'];

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE event_sessions (
      id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id   uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      title      text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
      room       text CHECK (length(btrim(room)) BETWEEN 1 AND 80),
      starts_at  timestamptz NOT NULL,
      ends_at    timestamptz NOT NULL,
      resources  text[] NOT NULL DEFAULT '{}'
                 CHECK (cardinality(resources) <= 10),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT event_sessions_order CHECK (ends_at > starts_at),
      CONSTRAINT event_sessions_id_event_key UNIQUE (id, event_id)
    );
    CREATE INDEX event_sessions_event_idx ON event_sessions (event_id, starts_at);
    CREATE TRIGGER event_sessions_set_updated_at BEFORE UPDATE ON event_sessions
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE FUNCTION event_sessions_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event events%ROWTYPE;
    BEGIN
      SELECT * INTO v_event FROM events WHERE id = NEW.event_id FOR UPDATE;
      IF TG_OP = 'UPDATE' AND NEW.event_id IS DISTINCT FROM OLD.event_id THEN
        RAISE EXCEPTION 'A session cannot move to another event' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.starts_at < v_event.starts_at
         OR (v_event.ends_at IS NOT NULL AND NEW.ends_at > v_event.ends_at) THEN
        RAISE EXCEPTION 'Sessions must be within the event''s start and end times'
          USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.room IS NOT NULL AND EXISTS (
           SELECT 1 FROM event_sessions s
            WHERE s.event_id = NEW.event_id AND s.id <> NEW.id AND s.room IS NOT NULL
              AND lower(btrim(s.room)) = lower(btrim(NEW.room))
              AND s.starts_at < NEW.ends_at AND NEW.starts_at < s.ends_at) THEN
        RAISE EXCEPTION 'Room % is already in use at that time', NEW.room USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
           SELECT 1 FROM session_staff a
             JOIN session_staff b ON b.staff_user_id = a.staff_user_id AND b.session_id <> NEW.id
             JOIN event_sessions o ON o.id = b.session_id
            WHERE a.session_id = NEW.id AND o.starts_at < NEW.ends_at AND NEW.starts_at < o.ends_at) THEN
        RAISE EXCEPTION 'A staff member would be in two sessions at once' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER event_sessions_guard BEFORE INSERT OR UPDATE ON event_sessions
      FOR EACH ROW EXECUTE FUNCTION event_sessions_guard();

    CREATE TABLE session_staff (
      session_id    uuid NOT NULL REFERENCES event_sessions (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      staff_user_id uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      created_at    timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, staff_user_id)
    );
    CREATE INDEX session_staff_staff_idx ON session_staff (staff_user_id);

    CREATE FUNCTION session_staff_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_session event_sessions%ROWTYPE;
    BEGIN
      SELECT * INTO v_session FROM event_sessions WHERE id = NEW.session_id;
      PERFORM 1 FROM events WHERE id = v_session.event_id FOR UPDATE;
      IF NOT EXISTS (SELECT 1 FROM event_staff WHERE event_id = v_session.event_id
                      AND staff_user_id = NEW.staff_user_id AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'Only gate staff assigned to this event can be allocated to its sessions'
          USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (
           SELECT 1 FROM session_staff a JOIN event_sessions o ON o.id = a.session_id
            WHERE a.staff_user_id = NEW.staff_user_id AND a.session_id <> NEW.session_id
              AND o.starts_at < v_session.ends_at AND v_session.starts_at < o.ends_at) THEN
        RAISE EXCEPTION 'A staff member would be in two sessions at once' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER session_staff_guard BEFORE INSERT ON session_staff
      FOR EACH ROW EXECUTE FUNCTION session_staff_guard();

    CREATE TABLE organiser_applications (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      full_name         text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 120),
      email             text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND position('@' IN email) > 1),
      phone             text CHECK (phone ~ '^[+]{0,1}[0-9]{9,15}$'),
      organisation_name text NOT NULL CHECK (length(btrim(organisation_name)) BETWEEN 1 AND 120),
      about             text NOT NULL CHECK (length(btrim(about)) BETWEEN 10 AND 2000),
      website_url       text CHECK (length(website_url) <= 300 AND website_url ~ '^https://'),
      status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      reviewed_by       uuid,
      reviewer_role     text CHECK (reviewer_role = 'admin'),
      reviewed_at       timestamptz,
      decision_note     text CHECK (length(decision_note) <= 1000),
      organiser_id      uuid REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      created_at        timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT organiser_applications_reviewer_fk FOREIGN KEY (reviewed_by, reviewer_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT organiser_applications_review CHECK (
        (status = 'pending') = (reviewed_at IS NULL)
        AND (reviewed_at IS NULL) = (reviewed_by IS NULL)
        AND (status = 'approved') = (organiser_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX organiser_applications_one_pending_key ON organiser_applications (lower(email))
      WHERE status = 'pending';
    CREATE INDEX organiser_applications_status_idx ON organiser_applications (status, created_at);

    CREATE FUNCTION organiser_applications_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'pending' THEN
          RAISE EXCEPTION 'A new application is pending' USING ERRCODE = 'check_violation';
        END IF;
        NEW.created_at := now();
        RETURN NEW;
      END IF;
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'A reviewed application cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.full_name IS DISTINCT FROM OLD.full_name OR NEW.email IS DISTINCT FROM OLD.email
         OR NEW.about IS DISTINCT FROM OLD.about OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'An application''s details cannot change' USING ERRCODE = 'check_violation';
      END IF;
      NEW.reviewed_at := now();
      RETURN NEW;
    END $$;
    CREATE TRIGGER organiser_applications_guard BEFORE INSERT OR UPDATE ON organiser_applications
      FOR EACH ROW EXECUTE FUNCTION organiser_applications_guard();
    CREATE TRIGGER organiser_applications_forbid_delete BEFORE DELETE ON organiser_applications
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();

    CREATE TABLE top_picks (
      event_id   uuid PRIMARY KEY REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      position   smallint NOT NULL CHECK (position BETWEEN 1 AND 12),
      added_by   uuid NOT NULL,
      added_role text NOT NULL DEFAULT 'admin' CHECK (added_role = 'admin'),
      added_at   timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT top_picks_added_by_fk FOREIGN KEY (added_by, added_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT
    );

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

export async function down(knex) {
  await knex.raw(`
    DROP TABLE top_picks;
    DROP TABLE organiser_applications;
    DROP FUNCTION organiser_applications_guard();
    DROP TABLE session_staff;
    DROP FUNCTION session_staff_guard();
    DROP TABLE event_sessions;
    DROP FUNCTION event_sessions_guard();
  `);
}
