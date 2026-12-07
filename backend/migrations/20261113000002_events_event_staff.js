// 002 — events and the gate-staff assignment history.
// See docs/analysis/DECISIONS.md (EVT-01, ACC-02, ACC-03, DB-14).

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE events (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organiser_id   uuid NOT NULL,
      organiser_role text NOT NULL DEFAULT 'organiser' CHECK (organiser_role = 'organiser'),
      title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
      venue          text NOT NULL CHECK (length(btrim(venue)) BETWEEN 1 AND 200),
      starts_at      timestamptz NOT NULL,
      ends_at        timestamptz,
      capacity       integer NOT NULL CHECK (capacity > 0),
      status         text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'published', 'ongoing', 'completed', 'cancelled')),
      is_synthetic   boolean NOT NULL DEFAULT false,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT events_ends_after_start CHECK (ends_at IS NULL OR ends_at > starts_at),
      -- Only an organiser can own an event.
      CONSTRAINT events_organiser_fk FOREIGN KEY (organiser_id, organiser_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      -- Target for "this person is the event's organiser" foreign keys.
      CONSTRAINT events_id_organiser_key UNIQUE (id, organiser_id)
    );

    CREATE INDEX events_organiser_idx ON events (organiser_id);
    CREATE INDEX events_status_starts_idx ON events (status, starts_at);

    CREATE TRIGGER events_set_updated_at BEFORE UPDATE ON events
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    -- EVT-01: Draft -> Published -> Ongoing -> Completed; Cancelled is terminal.
    CREATE FUNCTION events_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.organiser_id IS DISTINCT FROM OLD.organiser_id
         OR NEW.organiser_role IS DISTINCT FROM OLD.organiser_role THEN
        RAISE EXCEPTION 'An event''s organiser cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'draft'     AND NEW.status IN ('published', 'cancelled'))
        OR (OLD.status = 'published' AND NEW.status IN ('ongoing', 'cancelled'))
        OR (OLD.status = 'ongoing'   AND NEW.status IN ('completed', 'cancelled'))
      ) THEN
        RAISE EXCEPTION 'Invalid event status transition from % to %', OLD.status, NEW.status
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER events_guard_update BEFORE UPDATE ON events
      FOR EACH ROW EXECUTE FUNCTION events_guard_update();

    -- Full assignment history: a new row per assignment; at most one active per
    -- event and staff member; never overwritten or deleted (ACC-03, DB-14).
    CREATE TABLE event_staff (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id      uuid NOT NULL,
      staff_user_id uuid NOT NULL,
      staff_role    text NOT NULL DEFAULT 'gate_staff' CHECK (staff_role = 'gate_staff'),
      assigned_by   uuid NOT NULL,
      assigned_at   timestamptz NOT NULL DEFAULT now(),
      revoked_by    uuid,
      revoked_at    timestamptz,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now(),
      -- Only gate staff can be assigned.
      CONSTRAINT event_staff_staff_fk FOREIGN KEY (staff_user_id, staff_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      -- Only the event's own organiser can assign or revoke.
      CONSTRAINT event_staff_assigned_by_fk FOREIGN KEY (event_id, assigned_by)
        REFERENCES events (id, organiser_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT event_staff_revoked_by_fk FOREIGN KEY (event_id, revoked_by)
        REFERENCES events (id, organiser_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT event_staff_revocation_complete CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
      CONSTRAINT event_staff_revoked_after_assigned CHECK (revoked_at IS NULL OR revoked_at >= assigned_at),
      -- Target for check-in and scan foreign keys.
      CONSTRAINT event_staff_id_event_staff_key UNIQUE (id, event_id, staff_user_id)
    );

    CREATE UNIQUE INDEX event_staff_one_active_key ON event_staff (event_id, staff_user_id)
      WHERE revoked_at IS NULL;
    CREATE INDEX event_staff_staff_idx ON event_staff (staff_user_id);

    CREATE TRIGGER event_staff_set_updated_at BEFORE UPDATE ON event_staff
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE FUNCTION event_staff_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL THEN
          RAISE EXCEPTION 'A new assignment cannot already be revoked' USING ERRCODE = 'check_violation';
        END IF;
        NEW.assigned_at := now();
        RETURN NEW;
      END IF;
      IF NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.staff_user_id IS DISTINCT FROM OLD.staff_user_id
         OR NEW.staff_role IS DISTINCT FROM OLD.staff_role
         OR NEW.assigned_by IS DISTINCT FROM OLD.assigned_by
         OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Assignment records cannot be changed, only revoked' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.revoked_at IS NOT NULL
         AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by) THEN
        RAISE EXCEPTION 'An assignment can be revoked only once' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.revoked_at IS NULL AND NEW.revoked_by IS NOT NULL THEN
        NEW.revoked_at := now();
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER event_staff_guard BEFORE INSERT OR UPDATE ON event_staff
      FOR EACH ROW EXECUTE FUNCTION event_staff_guard();
    CREATE TRIGGER event_staff_forbid_delete BEFORE DELETE ON event_staff
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER event_staff_forbid_truncate BEFORE TRUNCATE ON event_staff
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP TABLE event_staff;
    DROP FUNCTION event_staff_guard();
    DROP TABLE events;
    DROP FUNCTION events_guard_update();
  `);
}
