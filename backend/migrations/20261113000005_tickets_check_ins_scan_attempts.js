// 005 — tickets, check-ins and scan attempts.
// See docs/analysis/DECISIONS.md (QR-01–QR-07, SEC-07, DB-08, DB-14, TKT-01–TKT-04).

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE tickets (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id            uuid NOT NULL,
      event_id            uuid NOT NULL,
      ticket_type_id      uuid NOT NULL,
      attendee_id         uuid NOT NULL,
      qr_token            text NOT NULL UNIQUE CHECK (qr_token ~ '^[A-Za-z0-9_-]{32,128}$'),
      status              text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'checked_in', 'cancelled')),
      issued_at           timestamptz NOT NULL DEFAULT now(),
      cancelled_at        timestamptz,
      cancelled_by        uuid REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      cancellation_reason text CHECK (length(btrim(cancellation_reason)) BETWEEN 1 AND 500),
      created_at          timestamptz NOT NULL DEFAULT now(),
      updated_at          timestamptz NOT NULL DEFAULT now(),
      -- A ticket matches its order's event, ticket type and buyer.
      CONSTRAINT tickets_order_fk FOREIGN KEY (order_id, event_id, ticket_type_id, attendee_id)
        REFERENCES orders (id, event_id, ticket_type_id, buyer_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT tickets_cancellation_fields CHECK (
        (status = 'cancelled') = (cancelled_at IS NOT NULL)
        AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
        AND (cancelled_at IS NULL) = (cancellation_reason IS NULL)),
      CONSTRAINT tickets_id_event_key UNIQUE (id, event_id)
    );

    CREATE INDEX tickets_order_idx ON tickets (order_id);
    CREATE INDEX tickets_attendee_idx ON tickets (attendee_id);
    CREATE INDEX tickets_event_status_idx ON tickets (event_id, status);

    CREATE TRIGGER tickets_set_updated_at BEFORE UPDATE ON tickets
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE FUNCTION tickets_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_order orders%ROWTYPE;
      v_count integer;
    BEGIN
      -- Lock order: event (share) -> ticket type -> order.
      PERFORM 1 FROM events WHERE id = NEW.event_id FOR SHARE;
      PERFORM 1 FROM ticket_types WHERE id = NEW.ticket_type_id FOR UPDATE;
      SELECT * INTO v_order FROM orders WHERE id = NEW.order_id FOR UPDATE;
      IF v_order.status IS DISTINCT FROM 'confirmed' THEN
        RAISE EXCEPTION 'Tickets can be issued only for a confirmed order' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.status <> 'valid' OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by IS NOT NULL
         OR NEW.cancellation_reason IS NOT NULL THEN
        RAISE EXCEPTION 'A new ticket must be valid' USING ERRCODE = 'check_violation';
      END IF;
      SELECT count(*) INTO v_count FROM tickets WHERE order_id = NEW.order_id;
      IF v_count >= v_order.quantity THEN
        RAISE EXCEPTION 'This order already has all % of its tickets', v_order.quantity
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.issued_at := now();
      RETURN NEW;
    END $$;

    CREATE TRIGGER tickets_before_insert BEFORE INSERT ON tickets
      FOR EACH ROW EXECUTE FUNCTION tickets_before_insert();

    -- Every issued ticket counts against inventory; the CHECK rejects anything beyond it,
    -- so free and complimentary tickets cannot bypass inventory or capacity.
    CREATE FUNCTION tickets_after_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM adjust_inventory(NEW.ticket_type_id, 1, 0);
      RETURN NULL;
    END $$;

    CREATE TRIGGER tickets_after_insert AFTER INSERT ON tickets
      FOR EACH ROW EXECUTE FUNCTION tickets_after_insert();

    CREATE FUNCTION tickets_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_organiser uuid;
    BEGIN
      IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.ticket_type_id IS DISTINCT FROM OLD.ticket_type_id
         OR NEW.attendee_id IS DISTINCT FROM OLD.attendee_id OR NEW.qr_token IS DISTINCT FROM OLD.qr_token
         OR NEW.issued_at IS DISTINCT FROM OLD.issued_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'A ticket''s details cannot change after it is issued' USING ERRCODE = 'check_violation';
      END IF;

      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'valid' AND NEW.status = 'checked_in' THEN
          IF NOT EXISTS (SELECT 1 FROM check_ins WHERE ticket_id = NEW.id) THEN
            RAISE EXCEPTION 'A ticket is checked in only by recording a check-in'
              USING ERRCODE = 'check_violation';
          END IF;
        ELSIF OLD.status = 'valid' AND NEW.status = 'cancelled' THEN
          SELECT organiser_id INTO v_organiser FROM events WHERE id = NEW.event_id;
          IF NEW.cancelled_by IS NULL OR NEW.cancelled_by NOT IN (NEW.attendee_id, v_organiser) THEN
            RAISE EXCEPTION 'Only the ticket holder or the event organiser can cancel a ticket'
              USING ERRCODE = 'check_violation';
          END IF;
          NEW.cancelled_at := now();
        ELSIF OLD.status = 'checked_in' THEN
          RAISE EXCEPTION 'A checked-in ticket cannot be cancelled or changed'
            USING ERRCODE = 'check_violation';
        ELSE
          RAISE EXCEPTION 'Invalid ticket status transition from % to %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
         OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
         OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason THEN
        RAISE EXCEPTION 'Cancellation details cannot change' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER tickets_guard_update BEFORE UPDATE ON tickets
      FOR EACH ROW EXECUTE FUNCTION tickets_guard_update();

    -- Cancelled is terminal, so this decrement can happen only once per ticket.
    CREATE FUNCTION tickets_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'valid' AND NEW.status = 'cancelled' THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, -1, 0);
      END IF;
      RETURN NULL;
    END $$;

    CREATE TRIGGER tickets_after_update AFTER UPDATE OF status ON tickets
      FOR EACH ROW EXECUTE FUNCTION tickets_after_update();
    CREATE TRIGGER tickets_forbid_delete BEFORE DELETE ON tickets
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER tickets_forbid_truncate BEFORE TRUNCATE ON tickets
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- At commit: a confirmed order has exactly "quantity" tickets (cancelled ones included,
    -- since they are never deleted); any other order has none.
    CREATE FUNCTION assert_order_ticket_count(p_order_id uuid) RETURNS void
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_status   text;
      v_quantity integer;
      v_count    integer;
    BEGIN
      SELECT status, quantity INTO v_status, v_quantity FROM orders WHERE id = p_order_id;
      SELECT count(*) INTO v_count FROM tickets WHERE order_id = p_order_id;
      IF v_status = 'confirmed' AND v_count <> v_quantity THEN
        RAISE EXCEPTION 'Confirmed order % must have exactly % tickets (has %)', p_order_id, v_quantity, v_count
          USING ERRCODE = 'check_violation';
      ELSIF v_status <> 'confirmed' AND v_count <> 0 THEN
        RAISE EXCEPTION 'Order % is % and cannot have tickets', p_order_id, v_status
          USING ERRCODE = 'check_violation';
      END IF;
    END $$;

    CREATE FUNCTION orders_ticket_count_check() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM assert_order_ticket_count(NEW.id);
      RETURN NULL;
    END $$;

    CREATE FUNCTION tickets_ticket_count_check() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM assert_order_ticket_count(NEW.order_id);
      RETURN NULL;
    END $$;

    CREATE CONSTRAINT TRIGGER orders_ticket_count_check AFTER INSERT OR UPDATE OF status ON orders
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION orders_ticket_count_check();
    CREATE CONSTRAINT TRIGGER tickets_ticket_count_check AFTER INSERT ON tickets
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tickets_ticket_count_check();

    -- Successful check-ins: append-only (DB-14).
    CREATE TABLE check_ins (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ticket_id      uuid NOT NULL UNIQUE,                          -- one check-in per ticket
      event_id       uuid NOT NULL,
      assignment_id  uuid NOT NULL,
      gate_staff_id  uuid NOT NULL,
      entrance_label text NOT NULL CHECK (length(btrim(entrance_label)) BETWEEN 1 AND 60),
      checked_in_at  timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT check_ins_ticket_fk FOREIGN KEY (ticket_id, event_id)
        REFERENCES tickets (id, event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      -- Points at the exact historical assignment the scanner worked under.
      CONSTRAINT check_ins_assignment_fk FOREIGN KEY (assignment_id, event_id, gate_staff_id)
        REFERENCES event_staff (id, event_id, staff_user_id) ON UPDATE RESTRICT ON DELETE RESTRICT
    );

    CREATE INDEX check_ins_event_time_idx ON check_ins (event_id, checked_in_at);

    CREATE FUNCTION check_ins_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event_status  text;
      v_ticket_status text;
      v_revoked_at    timestamptz;
    BEGIN
      -- Lock order: event (share) -> ticket (update) -> assignment (share).
      SELECT status INTO v_event_status FROM events WHERE id = NEW.event_id FOR SHARE;
      IF v_event_status IS DISTINCT FROM 'published' AND v_event_status IS DISTINCT FROM 'ongoing' THEN
        RAISE EXCEPTION 'Check-in is not open for this event' USING ERRCODE = 'check_violation';
      END IF;
      SELECT status INTO v_ticket_status FROM tickets
        WHERE id = NEW.ticket_id AND event_id = NEW.event_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Ticket not found for this event' USING ERRCODE = 'foreign_key_violation';
      END IF;
      IF v_ticket_status <> 'valid' THEN
        RAISE EXCEPTION 'Ticket is % and cannot be checked in', v_ticket_status
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT revoked_at INTO v_revoked_at FROM event_staff
        WHERE id = NEW.assignment_id AND event_id = NEW.event_id AND staff_user_id = NEW.gate_staff_id
        FOR SHARE;
      IF NOT FOUND OR v_revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'The scanner is not actively assigned to this event' USING ERRCODE = 'check_violation';
      END IF;
      NEW.checked_in_at := now();
      RETURN NEW;
    END $$;

    CREATE FUNCTION check_ins_after_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      UPDATE tickets SET status = 'checked_in' WHERE id = NEW.ticket_id;
      RETURN NULL;
    END $$;

    CREATE TRIGGER check_ins_before_insert BEFORE INSERT ON check_ins
      FOR EACH ROW EXECUTE FUNCTION check_ins_before_insert();
    CREATE TRIGGER check_ins_after_insert AFTER INSERT ON check_ins
      FOR EACH ROW EXECUTE FUNCTION check_ins_after_insert();
    CREATE TRIGGER check_ins_forbid_update BEFORE UPDATE ON check_ins
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER check_ins_forbid_delete BEFORE DELETE ON check_ins
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER check_ins_forbid_truncate BEFORE TRUNCATE ON check_ins
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- Every scan, accepted or rejected: append-only (QR-04, DEF-04, DB-14).
    CREATE TABLE scan_attempts (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id       uuid NOT NULL,
      assignment_id  uuid NOT NULL,
      gate_staff_id  uuid NOT NULL,
      entrance_label text NOT NULL CHECK (length(btrim(entrance_label)) BETWEEN 1 AND 60),
      -- Plain FK on purpose: a wrong_event scan records a ticket from another event.
      ticket_id      uuid REFERENCES tickets (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      token_sha256   text NOT NULL CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),   -- never the raw token
      outcome        text NOT NULL CHECK (outcome IN ('accepted', 'invalid_token', 'wrong_event',
                                                      'already_used', 'ticket_cancelled', 'event_not_open')),
      scanned_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT scan_attempts_assignment_fk FOREIGN KEY (assignment_id, event_id, gate_staff_id)
        REFERENCES event_staff (id, event_id, staff_user_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT scan_attempts_ticket_known CHECK (
        (outcome = 'invalid_token') = (ticket_id IS NULL))
    );

    CREATE INDEX scan_attempts_event_time_idx ON scan_attempts (event_id, scanned_at);

    CREATE FUNCTION scan_attempts_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_revoked_at timestamptz;
    BEGIN
      SELECT revoked_at INTO v_revoked_at FROM event_staff
        WHERE id = NEW.assignment_id AND event_id = NEW.event_id AND staff_user_id = NEW.gate_staff_id
        FOR SHARE;
      IF NOT FOUND OR v_revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'The scanner is not actively assigned to this event' USING ERRCODE = 'check_violation';
      END IF;
      NEW.scanned_at := now();
      RETURN NEW;
    END $$;

    CREATE TRIGGER scan_attempts_before_insert BEFORE INSERT ON scan_attempts
      FOR EACH ROW EXECUTE FUNCTION scan_attempts_before_insert();
    CREATE TRIGGER scan_attempts_forbid_update BEFORE UPDATE ON scan_attempts
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER scan_attempts_forbid_delete BEFORE DELETE ON scan_attempts
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER scan_attempts_forbid_truncate BEFORE TRUNCATE ON scan_attempts
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP TABLE scan_attempts;
    DROP FUNCTION scan_attempts_before_insert();
    DROP TABLE check_ins;
    DROP FUNCTION check_ins_after_insert();
    DROP FUNCTION check_ins_before_insert();
    DROP TRIGGER orders_ticket_count_check ON orders;
    DROP TABLE tickets;
    DROP FUNCTION tickets_ticket_count_check();
    DROP FUNCTION orders_ticket_count_check();
    DROP FUNCTION assert_order_ticket_count(uuid);
    DROP FUNCTION tickets_after_update();
    DROP FUNCTION tickets_guard_update();
    DROP FUNCTION tickets_after_insert();
    DROP FUNCTION tickets_before_insert();
  `);
}
