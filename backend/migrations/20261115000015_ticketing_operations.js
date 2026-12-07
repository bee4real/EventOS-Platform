// 015 — demo-feedback phase 2: ticketing and gate operations.
// See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8 (FB-03 group tiers, FB-04 complimentary limits, FB-12
// upgrades, FB-16 gate sales, FB-19 guest lookup, FB-21 transfers).
//
// Every rule stays in the database, as before: inventory and capacity (now counted in SEATS,
// so a "group of 4" ticket uses 4 places), the order and ticket lifecycles, single check-in
// and append-only history. Functions replaced here keep every check they had and add only
// what the new order kinds need.
//
//   orders.seats          quantity × the ticket type's group_size (set by the database)
//   orders.acted_by       the account that actually acted (sub-organiser, gate staff)
//   orders.kind           + 'upgrade' (M-Pesa balance for a better tier) and 'gate_cash'
//   tickets.holder_id     the current owner (transfers); attendee_id stays the original buyer
//   tickets.status        + 'upgraded' (replaced by the upgraded ticket; terminal)
//   check_ins.method      'qr' or 'lookup' (FB-19)

const ANALYTICS_ROLE = 'eventos_analytics_ro';

export async function up(knex) {
  await knex.raw(`
    -- ---- ticket types: group size and gate stock (FB-03, FB-16) -------------------------
    ALTER TABLE ticket_types
      ADD COLUMN group_size smallint NOT NULL DEFAULT 1 CHECK (group_size BETWEEN 1 AND 50),
      ADD COLUMN gate_sale boolean NOT NULL DEFAULT false,
      ADD CONSTRAINT ticket_types_whole_groups CHECK (quantity_total % group_size = 0),
      -- Gate stock is never sold online: it is private and sold only by assigned gate staff.
      ADD CONSTRAINT ticket_types_gate_stock_private CHECK (NOT gate_sale OR NOT is_public);

    CREATE FUNCTION ticket_types_group_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.group_size IS DISTINCT FROM OLD.group_size
         AND (OLD.quantity_issued > 0 OR OLD.quantity_reserved > 0
              OR EXISTS (SELECT 1 FROM orders WHERE ticket_type_id = OLD.id)) THEN
        RAISE EXCEPTION 'The group size cannot change once tickets have been taken'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER ticket_types_group_guard BEFORE UPDATE OF group_size ON ticket_types
      FOR EACH ROW EXECUTE FUNCTION ticket_types_group_guard();

    -- FB-16: whether assigned gate staff may sell this event's gate stock.
    ALTER TABLE events ADD COLUMN gate_sales_enabled boolean NOT NULL DEFAULT false;

    -- ---- orders ----------------------------------------------------------------------
    -- Order: drop the old rules, backfill, then add the new rules. Rules that relate several
    -- columns are added NOT VALID: PostgreSQL enforces them on every new and changed row, and
    -- skips only re-checking existing rows — none of which can have the new kinds at first
    -- deployment (only a lossy rollback-and-reapply cycle in tests could leave such rows).
    ALTER TABLE orders
      ADD COLUMN seats integer,
      ADD COLUMN acted_by uuid REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      ADD COLUMN upgrade_from_ticket_id uuid REFERENCES tickets (id) ON UPDATE RESTRICT ON DELETE RESTRICT;
    ALTER TABLE orders
      DROP CONSTRAINT orders_kind_check,
      DROP CONSTRAINT orders_quantity_check,
      DROP CONSTRAINT orders_unpaid_kinds_confirmed,
      DROP CONSTRAINT orders_settlement;
    UPDATE orders SET seats = quantity; -- (a rollback forgets group sizes)
    ALTER TABLE orders
      ALTER COLUMN seats SET NOT NULL,
      ADD CONSTRAINT orders_seats CHECK (seats >= quantity AND seats <= 50000),
      ADD CONSTRAINT orders_kind_check
        CHECK (kind IN ('purchase', 'free_claim', 'complimentary', 'upgrade', 'gate_cash')),
      -- FB-04: complimentary orders are no longer capped at 5 (capacity still applies).
      -- Attendee purchases, claims and upgrades keep the 5-per-order limit (PAY-02).
      ADD CONSTRAINT orders_quantity_check CHECK (
        quantity >= 1 AND (
          (kind IN ('purchase', 'free_claim', 'upgrade') AND quantity <= 5)
          OR (kind = 'gate_cash' AND quantity <= 20)
          OR (kind = 'complimentary' AND quantity <= 1000))),
      ADD CONSTRAINT orders_unpaid_kinds_confirmed CHECK (
        kind IN ('purchase', 'upgrade') OR (
          status = 'confirmed' AND expires_at IS NULL AND account_reference IS NULL
          AND settled_by_attempt_id IS NULL)),
      ADD CONSTRAINT orders_settlement CHECK (
        kind NOT IN ('purchase', 'upgrade')
        OR ((status IN ('confirmed', 'refund_required')) = (settled_by_attempt_id IS NOT NULL))),
      ADD CONSTRAINT orders_upgrade_rules CHECK (
        (kind = 'upgrade') = (upgrade_from_ticket_id IS NOT NULL)
        AND (kind <> 'upgrade' OR (
          unit_price_kes > 0 AND quantity = 1 AND issued_by IS NULL AND acted_by IS NOT NULL
          AND expires_at IS NOT NULL AND account_reference IS NOT NULL))) NOT VALID,
      ADD CONSTRAINT orders_gate_cash_rules CHECK (kind <> 'gate_cash' OR (
        list_price_kes > 0 AND unit_price_kes = list_price_kes AND issued_by IS NULL
        AND acted_by IS NOT NULL)) NOT VALID;

    -- One live upgrade per ticket: no concurrent upgrades, no double charge (FB-12).
    CREATE UNIQUE INDEX orders_one_live_upgrade_key ON orders (upgrade_from_ticket_id)
      WHERE kind = 'upgrade' AND status IN ('pending_payment', 'confirmed');
    CREATE INDEX orders_acted_by_idx ON orders (acted_by) WHERE acted_by IS NOT NULL;

    ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_order_kind_check;
    ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_order_kind_check
      CHECK (order_kind IN ('purchase', 'upgrade'));
    ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_refund_reason_check;
    ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_refund_reason_check
      CHECK (refund_reason IN ('duplicate_charge', 'no_inventory', 'upgrade_ineligible'));

    -- ---- tickets -----------------------------------------------------------------------
    ALTER TABLE tickets
      ADD COLUMN holder_id uuid,
      ADD COLUMN holder_role text NOT NULL DEFAULT 'attendee' CHECK (holder_role = 'attendee'),
      ADD COLUMN upgraded_at timestamptz;
    ALTER TABLE tickets DROP CONSTRAINT tickets_status_check;
    UPDATE tickets SET holder_id = attendee_id;
    ALTER TABLE tickets
      ALTER COLUMN holder_id SET NOT NULL,
      ADD CONSTRAINT tickets_holder_fk FOREIGN KEY (holder_id, holder_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      ADD CONSTRAINT tickets_status_check
        CHECK (status IN ('valid', 'checked_in', 'cancelled', 'upgraded')),
      ADD CONSTRAINT tickets_upgraded_at
        CHECK ((status = 'upgraded') = (upgraded_at IS NOT NULL)) NOT VALID;
    CREATE INDEX tickets_holder_idx ON tickets (holder_id);

    -- FB-21: every change of owner, append-only. The QR token is replaced at the same time,
    -- so the previous owner's copy of the code stops working.
    CREATE TABLE ticket_transfers (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      ticket_id      uuid NOT NULL REFERENCES tickets (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      from_holder_id uuid NOT NULL,
      to_holder_id   uuid NOT NULL,
      holder_role    text NOT NULL DEFAULT 'attendee' CHECK (holder_role = 'attendee'),
      transferred_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ticket_transfers_from_fk FOREIGN KEY (from_holder_id, holder_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT ticket_transfers_to_fk FOREIGN KEY (to_holder_id, holder_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT ticket_transfers_different CHECK (from_holder_id <> to_holder_id)
    );
    CREATE INDEX ticket_transfers_ticket_idx ON ticket_transfers (ticket_id, transferred_at);
    CREATE TRIGGER ticket_transfers_forbid_update BEFORE UPDATE ON ticket_transfers
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER ticket_transfers_forbid_delete BEFORE DELETE ON ticket_transfers
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER ticket_transfers_forbid_truncate BEFORE TRUNCATE ON ticket_transfers
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- The ONLY way a ticket changes owner. Only the current holder can give it away; the
    -- ticket must be valid; the new token comes from the backend's CSPRNG.
    CREATE FUNCTION transfer_ticket(p_ticket_id uuid, p_from uuid, p_to uuid, p_new_token text)
      RETURNS void LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_ticket tickets%ROWTYPE;
    BEGIN
      SELECT * INTO v_ticket FROM tickets WHERE id = p_ticket_id FOR UPDATE;
      IF NOT FOUND OR v_ticket.holder_id IS DISTINCT FROM p_from THEN
        RAISE EXCEPTION 'Only the current holder can transfer this ticket'
          USING ERRCODE = 'check_violation';
      END IF;
      IF v_ticket.status <> 'valid' THEN
        RAISE EXCEPTION 'A % ticket cannot be transferred', v_ticket.status USING ERRCODE = 'check_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM orders WHERE upgrade_from_ticket_id = p_ticket_id
                  AND status = 'pending_payment' AND expires_at > now()) THEN
        RAISE EXCEPTION 'This ticket has an upgrade payment in progress' USING ERRCODE = 'check_violation';
      END IF;
      PERFORM set_config('eventos.ticket_transfer', 'on', true);
      UPDATE tickets SET holder_id = p_to, qr_token = p_new_token WHERE id = p_ticket_id;
      PERFORM set_config('eventos.ticket_transfer', 'off', true);
      INSERT INTO ticket_transfers (ticket_id, from_holder_id, to_holder_id)
        VALUES (p_ticket_id, p_from, p_to);
      PERFORM log_event_activity(v_ticket.event_id, p_from, 'attendee', 'ticket.transferred',
        jsonb_build_object('ticketId', p_ticket_id, 'toHolderId', p_to));
    END $$;

    -- ---- check-ins: method (FB-19) ----------------------------------------------------
    ALTER TABLE check_ins ADD COLUMN method text NOT NULL DEFAULT 'qr' CHECK (method IN ('qr', 'lookup'));
    -- The original of an upgraded ticket is rejected as replaced (FB-12).
    ALTER TABLE scan_attempts DROP CONSTRAINT scan_attempts_outcome_check;
    ALTER TABLE scan_attempts ADD CONSTRAINT scan_attempts_outcome_check CHECK (outcome IN (
      'accepted', 'invalid_token', 'wrong_event', 'already_used', 'ticket_cancelled',
      'event_not_open', 'ticket_replaced'));

    -- (Attendee setup codes created by gate staff, FB-16, are allowed by migration 013.)

    -- ---- replaced functions --------------------------------------------------------------

    -- Whether p_staff is actively assigned to the event (gate sales).
    CREATE FUNCTION is_active_gate_staff(p_event_id uuid, p_staff uuid) RETURNS boolean
      LANGUAGE sql STABLE SET search_path = eventos, pg_temp AS $$
      SELECT EXISTS (SELECT 1 FROM event_staff WHERE event_id = p_event_id
                      AND staff_user_id = p_staff AND revoked_at IS NULL)
    $$;

    CREATE OR REPLACE FUNCTION orders_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event events%ROWTYPE;
      v_tt ticket_types%ROWTYPE;
      v_source tickets%ROWTYPE;
      v_gate_sale boolean;
    BEGIN
      -- Lock order: event (share) -> ticket type (update) -> [source ticket].
      SELECT * INTO v_event FROM events WHERE id = NEW.event_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Event not found' USING ERRCODE = 'foreign_key_violation';
      END IF;
      SELECT * INTO v_tt FROM ticket_types
        WHERE id = NEW.ticket_type_id AND event_id = NEW.event_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Ticket type not found for this event' USING ERRCODE = 'foreign_key_violation';
      END IF;

      -- The normal price must be the ticket type's real current price.
      IF NEW.list_price_kes IS DISTINCT FROM v_tt.price_kes THEN
        RAISE EXCEPTION 'list_price_kes must equal the ticket type''s current price'
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.seats := NEW.quantity * v_tt.group_size;

      -- A gate sale: an actively assigned staff member sells gate stock, with gate sales on.
      v_gate_sale := NEW.kind IN ('purchase', 'gate_cash') AND v_tt.gate_sale
                     AND NEW.acted_by IS NOT NULL AND v_event.gate_sales_enabled
                     AND is_active_gate_staff(NEW.event_id, NEW.acted_by);

      IF NEW.kind IN ('purchase', 'free_claim', 'gate_cash', 'upgrade') THEN
        IF v_event.status NOT IN ('published', 'ongoing') THEN
          RAISE EXCEPTION 'Tickets for this event are not available' USING ERRCODE = 'check_violation';
        END IF;
      END IF;

      IF NEW.kind IN ('purchase', 'free_claim') THEN
        IF NOT v_tt.is_public AND NOT v_gate_sale THEN                    -- TKT-03, FB-16
          RAISE EXCEPTION 'Only public ticket types can be bought or claimed'
            USING ERRCODE = 'check_violation';
        END IF;
        IF v_tt.gate_sale AND NOT v_gate_sale THEN
          RAISE EXCEPTION 'Gate stock is sold only by assigned gate staff' USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NEW.kind = 'gate_cash' THEN
        IF NOT v_gate_sale THEN
          RAISE EXCEPTION 'Cash sales are only for gate stock, by assigned gate staff, with gate sales on'
            USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NEW.kind = 'upgrade' THEN
        -- FB-12: the source ticket must be a valid ticket of the same event, held by the buyer,
        -- on a different ticket type; the target admits one person. A ticket from a group can
        -- be upgraded on its own: each person in a group already has their own ticket (own QR
        -- code, own holder), and the released group seat is returned like a cancellation.
        SELECT * INTO v_source FROM tickets WHERE id = NEW.upgrade_from_ticket_id FOR UPDATE;
        IF v_source.id IS NULL OR v_source.event_id <> NEW.event_id OR v_source.status <> 'valid'
           OR v_source.holder_id <> NEW.buyer_id OR v_source.ticket_type_id = NEW.ticket_type_id
           OR v_tt.group_size <> 1 THEN
          RAISE EXCEPTION 'This ticket cannot be upgraded to that ticket type' USING ERRCODE = 'check_violation';
        END IF;
      ELSIF v_event.status NOT IN ('draft', 'published', 'ongoing') THEN
        RAISE EXCEPTION 'Complimentary tickets cannot be issued for a % event', v_event.status
          USING ERRCODE = 'check_violation';
      END IF;

      -- Server-controlled fields.
      IF NEW.kind IN ('purchase', 'upgrade') THEN
        NEW.status := 'pending_payment';
        NEW.expires_at := now() + reservation_interval();
        NEW.confirmed_at := NULL;
      ELSE
        NEW.status := 'confirmed';
        NEW.expires_at := NULL;
        NEW.confirmed_at := now();
      END IF;
      NEW.settled_by_attempt_id := NULL;
      RETURN NEW;
    END $$;

    -- Paid orders (purchases and upgrades) reserve their seats.
    CREATE OR REPLACE FUNCTION orders_after_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.kind IN ('purchase', 'upgrade') THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, NEW.seats);
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION orders_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_attempt_status text;
      v_tt ticket_types%ROWTYPE;
    BEGIN
      IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
         OR NEW.buyer_role IS DISTINCT FROM OLD.buyer_role OR NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.ticket_type_id IS DISTINCT FROM OLD.ticket_type_id OR NEW.quantity IS DISTINCT FROM OLD.quantity
         OR NEW.seats IS DISTINCT FROM OLD.seats
         OR NEW.list_price_kes IS DISTINCT FROM OLD.list_price_kes
         OR NEW.unit_price_kes IS DISTINCT FROM OLD.unit_price_kes
         OR NEW.total_kes IS DISTINCT FROM OLD.total_kes OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
         OR NEW.acted_by IS DISTINCT FROM OLD.acted_by
         OR NEW.upgrade_from_ticket_id IS DISTINCT FROM OLD.upgrade_from_ticket_id
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
         OR NEW.account_reference IS DISTINCT FROM OLD.account_reference
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'An order''s details cannot change after it is created' USING ERRCODE = 'check_violation';
      END IF;

      IF NEW.settled_by_attempt_id IS DISTINCT FROM OLD.settled_by_attempt_id THEN
        IF OLD.settled_by_attempt_id IS NOT NULL THEN
          RAISE EXCEPTION 'This order has already been settled by a payment' USING ERRCODE = 'check_violation';
        END IF;
        SELECT status INTO v_attempt_status FROM payment_attempts
          WHERE id = NEW.settled_by_attempt_id AND order_id = NEW.id;
        IF v_attempt_status IS DISTINCT FROM 'succeeded' THEN
          RAISE EXCEPTION 'Only a successful payment attempt for this order can settle it'
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;

      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'pending_payment' AND NEW.status = 'confirmed' THEN
          NULL;
        ELSIF OLD.status = 'pending_payment' AND NEW.status = 'refund_required' AND NEW.kind = 'upgrade' THEN
          -- FB-12: paid, but the original ticket could no longer be upgraded.
          NULL;
        ELSIF OLD.status = 'pending_payment' AND NEW.status = 'expired' THEN
          IF now() < OLD.expires_at THEN
            RAISE EXCEPTION 'The order''s reservation has not expired yet' USING ERRCODE = 'check_violation';
          END IF;
        ELSIF OLD.status = 'expired' AND NEW.status IN ('confirmed', 'refund_required') THEN
          IF NEW.status = 'confirmed' THEN
            -- Late success (PAY-11): only if inventory is still available.
            PERFORM 1 FROM events WHERE id = NEW.event_id FOR SHARE;
            SELECT * INTO v_tt FROM ticket_types WHERE id = NEW.ticket_type_id FOR UPDATE;
            IF v_tt.quantity_issued + v_tt.quantity_reserved + NEW.seats > v_tt.quantity_total THEN
              RAISE EXCEPTION 'Not enough tickets left to confirm this order'
                USING ERRCODE = 'check_violation', HINT = 'Set the order to refund_required instead.';
            END IF;
          END IF;
        ELSE
          RAISE EXCEPTION 'Invalid order status transition from % to %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
        NEW.confirmed_at := CASE WHEN NEW.status = 'confirmed' THEN now() END;
      ELSIF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN
        RAISE EXCEPTION 'confirmed_at is set by the database' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    -- Releasing a reservation happens once: pending_payment can be left only once.
    CREATE OR REPLACE FUNCTION orders_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'pending_payment' AND NEW.status IN ('confirmed', 'expired', 'refund_required') THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, -NEW.seats);
      END IF;
      RETURN NULL;
    END $$;

    -- At commit: a confirmed order has exactly "seats" tickets; any other order has none.
    CREATE OR REPLACE FUNCTION assert_order_ticket_count(p_order_id uuid) RETURNS void
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_status text;
      v_seats  integer;
      v_count  integer;
    BEGIN
      SELECT status, seats INTO v_status, v_seats FROM orders WHERE id = p_order_id;
      SELECT count(*) INTO v_count FROM tickets WHERE order_id = p_order_id;
      IF v_status = 'confirmed' AND v_count <> v_seats THEN
        RAISE EXCEPTION 'Confirmed order % must have exactly % tickets (has %)', p_order_id, v_seats, v_count
          USING ERRCODE = 'check_violation';
      ELSIF v_status <> 'confirmed' AND v_count <> 0 THEN
        RAISE EXCEPTION 'Order % is % and cannot have tickets', p_order_id, v_status
          USING ERRCODE = 'check_violation';
      END IF;
    END $$;

    CREATE OR REPLACE FUNCTION tickets_before_insert() RETURNS trigger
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
         OR NEW.cancellation_reason IS NOT NULL OR NEW.upgraded_at IS NOT NULL THEN
        RAISE EXCEPTION 'A new ticket must be valid' USING ERRCODE = 'check_violation';
      END IF;
      SELECT count(*) INTO v_count FROM tickets WHERE order_id = NEW.order_id;
      IF v_count >= v_order.seats THEN
        RAISE EXCEPTION 'This order already has all % of its tickets', v_order.seats
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.issued_at := now();
      NEW.holder_id := NEW.attendee_id;   -- a new ticket belongs to the order's buyer
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION tickets_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_organiser uuid;
    BEGIN
      IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.ticket_type_id IS DISTINCT FROM OLD.ticket_type_id
         OR NEW.attendee_id IS DISTINCT FROM OLD.attendee_id
         OR NEW.issued_at IS DISTINCT FROM OLD.issued_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'A ticket''s details cannot change after it is issued' USING ERRCODE = 'check_violation';
      END IF;

      -- FB-21: owner and QR token change together, only through transfer_ticket().
      IF NEW.holder_id IS DISTINCT FROM OLD.holder_id OR NEW.qr_token IS DISTINCT FROM OLD.qr_token THEN
        IF current_setting('eventos.ticket_transfer', true) IS DISTINCT FROM 'on'
           OR NEW.holder_id IS NOT DISTINCT FROM OLD.holder_id
           OR NEW.qr_token IS NOT DISTINCT FROM OLD.qr_token
           OR OLD.status <> 'valid' OR NEW.status <> 'valid' THEN
          RAISE EXCEPTION 'A ticket changes owner only through a transfer' USING ERRCODE = 'check_violation';
        END IF;
      END IF;

      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'valid' AND NEW.status = 'checked_in' THEN
          IF NOT EXISTS (SELECT 1 FROM check_ins WHERE ticket_id = NEW.id) THEN
            RAISE EXCEPTION 'A ticket is checked in only by recording a check-in'
              USING ERRCODE = 'check_violation';
          END IF;
        ELSIF OLD.status = 'valid' AND NEW.status = 'cancelled' THEN
          SELECT organiser_id INTO v_organiser FROM events WHERE id = NEW.event_id;
          IF NEW.cancelled_by IS NULL OR NEW.cancelled_by NOT IN (NEW.holder_id, v_organiser) THEN
            RAISE EXCEPTION 'Only the ticket holder or the event organiser can cancel a ticket'
              USING ERRCODE = 'check_violation';
          END IF;
          NEW.cancelled_at := now();
        ELSIF OLD.status = 'valid' AND NEW.status = 'upgraded' THEN
          -- FB-12: only when the upgrade payment has been confirmed.
          IF NOT EXISTS (SELECT 1 FROM orders WHERE upgrade_from_ticket_id = NEW.id
                          AND kind = 'upgrade' AND status = 'confirmed') THEN
            RAISE EXCEPTION 'A ticket is upgraded only by a confirmed upgrade payment'
              USING ERRCODE = 'check_violation';
          END IF;
          NEW.upgraded_at := now();
        ELSIF OLD.status = 'checked_in' THEN
          RAISE EXCEPTION 'A checked-in ticket cannot be cancelled or changed'
            USING ERRCODE = 'check_violation';
        ELSE
          RAISE EXCEPTION 'Invalid ticket status transition from % to %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
         OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
         OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason
         OR NEW.upgraded_at IS DISTINCT FROM OLD.upgraded_at THEN
        RAISE EXCEPTION 'Cancellation and upgrade details cannot change' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    -- Cancelled and upgraded are terminal, so each seat is released once.
    CREATE OR REPLACE FUNCTION tickets_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'valid' AND NEW.status IN ('cancelled', 'upgraded') THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, -1, 0);
      END IF;
      RETURN NULL;
    END $$;

    -- At commit: every successful payment settles its order or is flagged for refund.
    CREATE OR REPLACE FUNCTION payment_attempts_settlement_check() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_attempt payment_attempts%ROWTYPE;
      v_order   orders%ROWTYPE;
    BEGIN
      SELECT * INTO v_attempt FROM payment_attempts WHERE id = NEW.id;
      IF v_attempt.status <> 'succeeded' THEN
        RETURN NULL;
      END IF;
      SELECT * INTO v_order FROM orders WHERE id = v_attempt.order_id;
      IF v_order.settled_by_attempt_id = v_attempt.id THEN
        IF v_order.status = 'refund_required'
           AND NOT (v_attempt.refund_due AND v_attempt.refund_reason IN ('no_inventory', 'upgrade_ineligible')) THEN
          RAISE EXCEPTION 'Payment % settles a refund_required order and must be flagged for refund', v_attempt.id
            USING ERRCODE = 'check_violation';
        END IF;
        IF v_order.status = 'confirmed' AND v_attempt.refund_due THEN
          RAISE EXCEPTION 'Payment % confirmed its order and cannot be flagged for refund', v_attempt.id
            USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NOT (v_attempt.refund_due AND v_attempt.refund_reason = 'duplicate_charge') THEN
        RAISE EXCEPTION 'Successful payment % neither settles its order nor is flagged as a duplicate charge', v_attempt.id
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION check_ins_log_activity() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM log_event_activity(NEW.event_id, NEW.gate_staff_id, 'gate_staff', 'ticket.admitted',
        jsonb_build_object('ticketId', NEW.ticket_id, 'entrance', NEW.entrance_label, 'method', NEW.method));
      RETURN NULL;
    END $$;

    -- Gate cash sales are logged with the staff member who recorded them (FB-16, FB-18).
    CREATE FUNCTION orders_log_gate_cash() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.kind = 'gate_cash' THEN
        PERFORM log_event_activity(NEW.event_id, NEW.acted_by, 'gate_staff', 'order.cash_recorded',
          jsonb_build_object('orderId', NEW.id, 'quantity', NEW.quantity, 'amountKes', NEW.total_kes));
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER orders_log_gate_cash AFTER INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_log_gate_cash();

    REVOKE ALL ON ticket_transfers FROM PUBLIC;
  `);
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON ticket_transfers FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

// Rollback restores the 001–014 behaviour. Like 013, restored CHECKs are NOT VALID so that
// rows created with the new kinds and statuses never block it; no data is changed.
export async function down(knex) {
  await knex.raw(`
    DROP TRIGGER orders_log_gate_cash ON orders;
    DROP FUNCTION orders_log_gate_cash();

    CREATE OR REPLACE FUNCTION check_ins_log_activity() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM log_event_activity(NEW.event_id, NEW.gate_staff_id, 'gate_staff', 'ticket.admitted',
        jsonb_build_object('ticketId', NEW.ticket_id, 'entrance', NEW.entrance_label));
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION payment_attempts_settlement_check() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_attempt payment_attempts%ROWTYPE;
      v_order   orders%ROWTYPE;
    BEGIN
      SELECT * INTO v_attempt FROM payment_attempts WHERE id = NEW.id;
      IF v_attempt.status <> 'succeeded' THEN
        RETURN NULL;
      END IF;
      SELECT * INTO v_order FROM orders WHERE id = v_attempt.order_id;
      IF v_order.settled_by_attempt_id = v_attempt.id THEN
        IF v_order.status = 'refund_required'
           AND NOT (v_attempt.refund_due AND v_attempt.refund_reason = 'no_inventory') THEN
          RAISE EXCEPTION 'Payment % settles a refund_required order and must be flagged no_inventory', v_attempt.id
            USING ERRCODE = 'check_violation';
        END IF;
        IF v_order.status = 'confirmed' AND v_attempt.refund_due THEN
          RAISE EXCEPTION 'Payment % confirmed its order and cannot be flagged for refund', v_attempt.id
            USING ERRCODE = 'check_violation';
        END IF;
      ELSIF NOT (v_attempt.refund_due AND v_attempt.refund_reason = 'duplicate_charge') THEN
        RAISE EXCEPTION 'Successful payment % neither settles its order nor is flagged as a duplicate charge', v_attempt.id
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION tickets_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'valid' AND NEW.status = 'cancelled' THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, -1, 0);
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION tickets_guard_update() RETURNS trigger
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

    CREATE OR REPLACE FUNCTION tickets_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_order orders%ROWTYPE;
      v_count integer;
    BEGIN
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

    CREATE OR REPLACE FUNCTION assert_order_ticket_count(p_order_id uuid) RETURNS void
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

    CREATE OR REPLACE FUNCTION orders_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'pending_payment' AND NEW.status IN ('confirmed', 'expired') THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, -NEW.quantity);
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION orders_guard_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_attempt_status text;
      v_tt ticket_types%ROWTYPE;
    BEGIN
      IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
         OR NEW.buyer_role IS DISTINCT FROM OLD.buyer_role OR NEW.event_id IS DISTINCT FROM OLD.event_id
         OR NEW.ticket_type_id IS DISTINCT FROM OLD.ticket_type_id OR NEW.quantity IS DISTINCT FROM OLD.quantity
         OR NEW.list_price_kes IS DISTINCT FROM OLD.list_price_kes
         OR NEW.unit_price_kes IS DISTINCT FROM OLD.unit_price_kes
         OR NEW.total_kes IS DISTINCT FROM OLD.total_kes OR NEW.issued_by IS DISTINCT FROM OLD.issued_by
         OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
         OR NEW.account_reference IS DISTINCT FROM OLD.account_reference
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'An order''s details cannot change after it is created' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.settled_by_attempt_id IS DISTINCT FROM OLD.settled_by_attempt_id THEN
        IF OLD.settled_by_attempt_id IS NOT NULL THEN
          RAISE EXCEPTION 'This order has already been settled by a payment' USING ERRCODE = 'check_violation';
        END IF;
        SELECT status INTO v_attempt_status FROM payment_attempts
          WHERE id = NEW.settled_by_attempt_id AND order_id = NEW.id;
        IF v_attempt_status IS DISTINCT FROM 'succeeded' THEN
          RAISE EXCEPTION 'Only a successful payment attempt for this order can settle it'
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'pending_payment' AND NEW.status = 'confirmed' THEN
          NULL;
        ELSIF OLD.status = 'pending_payment' AND NEW.status = 'expired' THEN
          IF now() < OLD.expires_at THEN
            RAISE EXCEPTION 'The order''s reservation has not expired yet' USING ERRCODE = 'check_violation';
          END IF;
        ELSIF OLD.status = 'expired' AND NEW.status IN ('confirmed', 'refund_required') THEN
          IF NEW.status = 'confirmed' THEN
            PERFORM 1 FROM events WHERE id = NEW.event_id FOR SHARE;
            SELECT * INTO v_tt FROM ticket_types WHERE id = NEW.ticket_type_id FOR UPDATE;
            IF v_tt.quantity_issued + v_tt.quantity_reserved + NEW.quantity > v_tt.quantity_total THEN
              RAISE EXCEPTION 'Not enough tickets left to confirm this order'
                USING ERRCODE = 'check_violation', HINT = 'Set the order to refund_required instead.';
            END IF;
          END IF;
        ELSE
          RAISE EXCEPTION 'Invalid order status transition from % to %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
        END IF;
        NEW.confirmed_at := CASE WHEN NEW.status = 'confirmed' THEN now() END;
      ELSIF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN
        RAISE EXCEPTION 'confirmed_at is set by the database' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE OR REPLACE FUNCTION orders_after_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.kind = 'purchase' THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, NEW.quantity);
      END IF;
      RETURN NULL;
    END $$;

    CREATE OR REPLACE FUNCTION orders_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event_status text;
      v_tt ticket_types%ROWTYPE;
    BEGIN
      SELECT status INTO v_event_status FROM events WHERE id = NEW.event_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Event not found' USING ERRCODE = 'foreign_key_violation';
      END IF;
      SELECT * INTO v_tt FROM ticket_types
        WHERE id = NEW.ticket_type_id AND event_id = NEW.event_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Ticket type not found for this event' USING ERRCODE = 'foreign_key_violation';
      END IF;
      IF NEW.list_price_kes IS DISTINCT FROM v_tt.price_kes THEN
        RAISE EXCEPTION 'list_price_kes must equal the ticket type''s current price'
          USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.kind IN ('purchase', 'free_claim') THEN
        IF NOT v_tt.is_public THEN
          RAISE EXCEPTION 'Only public ticket types can be bought or claimed'
            USING ERRCODE = 'check_violation';
        END IF;
        IF v_event_status NOT IN ('published', 'ongoing') THEN
          RAISE EXCEPTION 'Tickets for this event are not available' USING ERRCODE = 'check_violation';
        END IF;
      ELSIF v_event_status NOT IN ('draft', 'published', 'ongoing') THEN
        RAISE EXCEPTION 'Complimentary tickets cannot be issued for a % event', v_event_status
          USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.kind = 'purchase' THEN
        NEW.status := 'pending_payment';
        NEW.expires_at := now() + reservation_interval();
        NEW.confirmed_at := NULL;
      ELSE
        NEW.status := 'confirmed';
        NEW.expires_at := NULL;
        NEW.confirmed_at := now();
      END IF;
      NEW.settled_by_attempt_id := NULL;
      RETURN NEW;
    END $$;

    DROP FUNCTION is_active_gate_staff(uuid, uuid);

    ALTER TABLE scan_attempts DROP CONSTRAINT scan_attempts_outcome_check;
    ALTER TABLE scan_attempts ADD CONSTRAINT scan_attempts_outcome_check CHECK (outcome IN (
      'accepted', 'invalid_token', 'wrong_event', 'already_used', 'ticket_cancelled',
      'event_not_open')) NOT VALID;
    ALTER TABLE check_ins DROP COLUMN method;
    DROP FUNCTION transfer_ticket(uuid, uuid, uuid, text);
    DROP TABLE ticket_transfers;
    ALTER TABLE tickets DROP CONSTRAINT tickets_upgraded_at;
    ALTER TABLE tickets DROP CONSTRAINT tickets_status_check;
    ALTER TABLE tickets ADD CONSTRAINT tickets_status_check
      CHECK (status IN ('valid', 'checked_in', 'cancelled')) NOT VALID;
    ALTER TABLE tickets DROP CONSTRAINT tickets_holder_fk;
    DROP INDEX tickets_holder_idx;
    ALTER TABLE tickets DROP COLUMN upgraded_at, DROP COLUMN holder_role, DROP COLUMN holder_id;

    ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_refund_reason_check;
    ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_refund_reason_check
      CHECK (refund_reason IN ('duplicate_charge', 'no_inventory')) NOT VALID;
    ALTER TABLE payment_attempts DROP CONSTRAINT payment_attempts_order_kind_check;
    ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_order_kind_check
      CHECK (order_kind = 'purchase') NOT VALID;

    DROP INDEX orders_acted_by_idx;
    DROP INDEX orders_one_live_upgrade_key;
    ALTER TABLE orders DROP CONSTRAINT orders_gate_cash_rules;
    ALTER TABLE orders DROP CONSTRAINT orders_upgrade_rules;
    ALTER TABLE orders DROP CONSTRAINT orders_settlement;
    ALTER TABLE orders ADD CONSTRAINT orders_settlement CHECK (kind <> 'purchase' OR (
      (status IN ('confirmed', 'refund_required')) = (settled_by_attempt_id IS NOT NULL))) NOT VALID;
    ALTER TABLE orders DROP CONSTRAINT orders_unpaid_kinds_confirmed;
    ALTER TABLE orders ADD CONSTRAINT orders_unpaid_kinds_confirmed CHECK (kind = 'purchase' OR (
      status = 'confirmed' AND expires_at IS NULL AND account_reference IS NULL
      AND settled_by_attempt_id IS NULL)) NOT VALID;
    ALTER TABLE orders DROP CONSTRAINT orders_quantity_check;
    ALTER TABLE orders ADD CONSTRAINT orders_quantity_check CHECK (quantity BETWEEN 1 AND 5) NOT VALID;
    ALTER TABLE orders DROP CONSTRAINT orders_kind_check;
    ALTER TABLE orders ADD CONSTRAINT orders_kind_check
      CHECK (kind IN ('purchase', 'free_claim', 'complimentary')) NOT VALID;
    ALTER TABLE orders DROP CONSTRAINT orders_seats;
    ALTER TABLE orders DROP COLUMN upgrade_from_ticket_id, DROP COLUMN acted_by, DROP COLUMN seats;

    ALTER TABLE events DROP COLUMN gate_sales_enabled;
    DROP TRIGGER ticket_types_group_guard ON ticket_types;
    DROP FUNCTION ticket_types_group_guard();
    ALTER TABLE ticket_types
      DROP CONSTRAINT ticket_types_gate_stock_private,
      DROP CONSTRAINT ticket_types_whole_groups,
      DROP COLUMN gate_sale,
      DROP COLUMN group_size;
  `);
}
