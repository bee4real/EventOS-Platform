// 004 — orders and M-Pesa payment attempts.
// See docs/analysis/DECISIONS.md (PAY-02–PAY-12, DB-02–DB-14, TKT-01–TKT-04, ACC-05).
//
// Lock order for every inventory-changing path (DB-14):
//   event (FOR SHARE) -> ticket type (FOR UPDATE) -> order (FOR UPDATE) -> payment attempt -> ticket
// Inserts take these locks inside the triggers. For UPDATEs the service layer must lock the
// rows in this order before updating; the triggers repeat the locks (no-ops when held).

export async function up(knex) {
  await knex.raw(`
    -- Reservation window for paid orders: 5 minutes (PAY-02). Tests may shorten it for the
    -- current transaction with SET LOCAL eventos.reservation_seconds; it can never be longer.
    CREATE FUNCTION reservation_interval() RETURNS interval
      LANGUAGE plpgsql STABLE SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_seconds integer := COALESCE(NULLIF(current_setting('eventos.reservation_seconds', true), '')::integer, 300);
    BEGIN
      IF v_seconds < 1 OR v_seconds > 300 THEN
        RAISE EXCEPTION 'eventos.reservation_seconds must be between 1 and 300';
      END IF;
      RETURN make_interval(secs => v_seconds);
    END $$;

    CREATE TABLE orders (
      id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind                  text NOT NULL CHECK (kind IN ('purchase', 'free_claim', 'complimentary')),
      buyer_id              uuid NOT NULL,
      buyer_role            text NOT NULL DEFAULT 'attendee' CHECK (buyer_role = 'attendee'),
      event_id              uuid NOT NULL,
      ticket_type_id        uuid NOT NULL,
      quantity              smallint NOT NULL CHECK (quantity BETWEEN 1 AND 5),
      list_price_kes        integer NOT NULL CHECK (list_price_kes >= 0),   -- ticket type's price at the time
      unit_price_kes        integer NOT NULL CHECK (unit_price_kes >= 0),   -- amount actually charged
      total_kes             integer NOT NULL,
      issued_by             uuid,
      status                text NOT NULL
                            CHECK (status IN ('pending_payment', 'confirmed', 'expired', 'refund_required')),
      expires_at            timestamptz,
      confirmed_at          timestamptz,
      account_reference     text UNIQUE CHECK (account_reference ~ '^[A-Z0-9]{1,12}$'),
      settled_by_attempt_id uuid UNIQUE,
      created_at            timestamptz NOT NULL DEFAULT now(),
      updated_at            timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orders_total CHECK (total_kes = unit_price_kes * quantity),
      -- Only attendee accounts hold tickets (ACC-05).
      CONSTRAINT orders_buyer_fk FOREIGN KEY (buyer_id, buyer_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      -- The ticket type must belong to the order's event.
      CONSTRAINT orders_ticket_type_fk FOREIGN KEY (ticket_type_id, event_id)
        REFERENCES ticket_types (id, event_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      -- A complimentary issuer must be this event's organiser (TKT-02).
      CONSTRAINT orders_issued_by_fk FOREIGN KEY (event_id, issued_by)
        REFERENCES events (id, organiser_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT orders_purchase_rules CHECK (kind <> 'purchase' OR (
        list_price_kes > 0 AND unit_price_kes = list_price_kes AND issued_by IS NULL
        AND expires_at IS NOT NULL AND account_reference IS NOT NULL)),
      CONSTRAINT orders_free_claim_rules CHECK (kind <> 'free_claim' OR (
        list_price_kes = 0 AND unit_price_kes = 0 AND quantity = 1 AND issued_by IS NULL)),
      CONSTRAINT orders_complimentary_rules CHECK (kind <> 'complimentary' OR (
        unit_price_kes = 0 AND issued_by IS NOT NULL)),
      CONSTRAINT orders_unpaid_kinds_confirmed CHECK (kind = 'purchase' OR (
        status = 'confirmed' AND expires_at IS NULL AND account_reference IS NULL
        AND settled_by_attempt_id IS NULL)),
      -- Exactly one payment settles a paid order (PAY-12).
      CONSTRAINT orders_settlement CHECK (kind <> 'purchase' OR (
        (status IN ('confirmed', 'refund_required')) = (settled_by_attempt_id IS NOT NULL))),
      CONSTRAINT orders_confirmed_at CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
      -- Targets for ticket and payment foreign keys.
      CONSTRAINT orders_match_key UNIQUE (id, event_id, ticket_type_id, buyer_id),
      CONSTRAINT orders_payment_key UNIQUE (id, total_kes, kind)
    );

    -- One free claim per attendee per ticket type, permanently (TKT-04).
    CREATE UNIQUE INDEX orders_one_free_claim_key ON orders (buyer_id, ticket_type_id)
      WHERE kind = 'free_claim';
    CREATE INDEX orders_buyer_idx ON orders (buyer_id);
    CREATE INDEX orders_event_idx ON orders (event_id);
    CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE status = 'pending_payment';

    CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON orders
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE FUNCTION orders_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event_status text;
      v_tt ticket_types%ROWTYPE;
    BEGIN
      -- Lock order: event (share) -> ticket type (update).
      SELECT status INTO v_event_status FROM events WHERE id = NEW.event_id FOR SHARE;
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

      IF NEW.kind IN ('purchase', 'free_claim') THEN
        IF NOT v_tt.is_public THEN                                         -- TKT-03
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

      -- Server-controlled fields.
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

    CREATE TRIGGER orders_before_insert BEFORE INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_before_insert();

    -- Paid orders reserve inventory. The ticket_types CHECK rejects overselling.
    CREATE FUNCTION orders_after_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.kind = 'purchase' THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, NEW.quantity);
      END IF;
      RETURN NULL;
    END $$;

    CREATE TRIGGER orders_after_insert AFTER INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_after_insert();

    CREATE FUNCTION orders_guard_update() RETURNS trigger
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
            -- Late success (PAY-11): only if inventory is still available.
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

    CREATE TRIGGER orders_guard_update BEFORE UPDATE ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_guard_update();

    -- Releasing a reservation happens once: pending_payment can be left only once.
    CREATE FUNCTION orders_after_update() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF OLD.status = 'pending_payment' AND NEW.status IN ('confirmed', 'expired') THEN
        PERFORM adjust_inventory(NEW.ticket_type_id, 0, -NEW.quantity);
      END IF;
      RETURN NULL;
    END $$;

    CREATE TRIGGER orders_after_update AFTER UPDATE OF status ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_after_update();
    CREATE TRIGGER orders_forbid_delete BEFORE DELETE ON orders
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER orders_forbid_truncate BEFORE TRUNCATE ON orders
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    CREATE TABLE payment_attempts (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id             uuid NOT NULL,
      order_kind           text NOT NULL DEFAULT 'purchase' CHECK (order_kind = 'purchase'),
      amount_kes           integer NOT NULL CHECK (amount_kes >= 1),
      phone_number         text NOT NULL CHECK (phone_number ~ '^254[0-9]{9}$'),
      status               text NOT NULL DEFAULT 'initiating'
                           CHECK (status IN ('initiating', 'pending', 'succeeded', 'failed',
                                             'cancelled', 'timed_out', 'error')),
      merchant_request_id  text UNIQUE,
      checkout_request_id  text UNIQUE,
      mpesa_receipt_number text UNIQUE,
      result_code          integer,
      result_desc          text CHECK (length(result_desc) <= 500),
      transaction_date     timestamptz,
      callback_received_at timestamptz,
      last_queried_at      timestamptz,
      refund_due           boolean NOT NULL DEFAULT false,
      refund_reason        text CHECK (refund_reason IN ('duplicate_charge', 'no_inventory')),
      created_at           timestamptz NOT NULL DEFAULT now(),
      updated_at           timestamptz NOT NULL DEFAULT now(),
      -- Only paid orders, and only for exactly the order's total.
      CONSTRAINT payment_attempts_order_fk FOREIGN KEY (order_id, amount_kes, order_kind)
        REFERENCES orders (id, total_kes, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT payment_attempts_refund_reason CHECK (refund_due = (refund_reason IS NOT NULL)),
      CONSTRAINT payment_attempts_refund_needs_success CHECK (NOT refund_due OR status = 'succeeded'),
      CONSTRAINT payment_attempts_success_code CHECK (status <> 'succeeded' OR result_code = 0),
      CONSTRAINT payment_attempts_accepted_has_checkout CHECK (
        status NOT IN ('pending', 'succeeded') OR checkout_request_id IS NOT NULL),
      CONSTRAINT payment_attempts_id_order_key UNIQUE (id, order_id)
    );

    -- At most one attempt in progress per order.
    CREATE UNIQUE INDEX payment_attempts_one_active_key ON payment_attempts (order_id)
      WHERE status IN ('initiating', 'pending');
    CREATE INDEX payment_attempts_refund_due_idx ON payment_attempts (order_id) WHERE refund_due;

    CREATE TRIGGER payment_attempts_set_updated_at BEFORE UPDATE ON payment_attempts
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    ALTER TABLE orders ADD CONSTRAINT orders_settled_by_fk
      FOREIGN KEY (settled_by_attempt_id, id) REFERENCES payment_attempts (id, order_id)
      ON UPDATE RESTRICT ON DELETE RESTRICT;

    CREATE FUNCTION payment_attempts_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_order orders%ROWTYPE;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        -- A new attempt only while the order's reservation is valid (PAY-08 retry window).
        SELECT * INTO v_order FROM orders WHERE id = NEW.order_id FOR UPDATE;
        IF v_order.status <> 'pending_payment' OR now() >= v_order.expires_at THEN
          RAISE EXCEPTION 'This order can no longer be paid' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.status <> 'initiating' OR NEW.mpesa_receipt_number IS NOT NULL OR NEW.refund_due
           OR NEW.result_code IS NOT NULL THEN
          RAISE EXCEPTION 'A new payment attempt must start as initiating' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END IF;

      IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.order_kind IS DISTINCT FROM OLD.order_kind
         OR NEW.amount_kes IS DISTINCT FROM OLD.amount_kes OR NEW.phone_number IS DISTINCT FROM OLD.phone_number
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'A payment attempt''s details cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF (OLD.merchant_request_id IS NOT NULL AND NEW.merchant_request_id IS DISTINCT FROM OLD.merchant_request_id)
         OR (OLD.checkout_request_id IS NOT NULL AND NEW.checkout_request_id IS DISTINCT FROM OLD.checkout_request_id)
         OR (OLD.mpesa_receipt_number IS NOT NULL AND NEW.mpesa_receipt_number IS DISTINCT FROM OLD.mpesa_receipt_number) THEN
        RAISE EXCEPTION 'Safaricom references can be set only once' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.refund_due AND (NEW.refund_due IS DISTINCT FROM OLD.refund_due
                             OR NEW.refund_reason IS DISTINCT FROM OLD.refund_reason) THEN
        RAISE EXCEPTION 'A refund flag can be set only once' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
           (OLD.status = 'initiating' AND NEW.status IN ('pending', 'error'))
        OR (OLD.status = 'pending' AND NEW.status IN ('succeeded', 'failed', 'cancelled', 'timed_out', 'error'))
        OR (OLD.status IN ('failed', 'cancelled', 'timed_out', 'error') AND NEW.status = 'succeeded')
      ) THEN
        RAISE EXCEPTION 'Invalid payment attempt transition from % to %', OLD.status, NEW.status
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER payment_attempts_guard BEFORE INSERT OR UPDATE ON payment_attempts
      FOR EACH ROW EXECUTE FUNCTION payment_attempts_guard();
    CREATE TRIGGER payment_attempts_forbid_delete BEFORE DELETE ON payment_attempts
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER payment_attempts_forbid_truncate BEFORE TRUNCATE ON payment_attempts
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- At commit: every successful payment is either its order's settlement or flagged for
    -- refund (PAY-11, PAY-12). No success can be left unaccounted for.
    CREATE FUNCTION payment_attempts_settlement_check() RETURNS trigger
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

    CREATE CONSTRAINT TRIGGER payment_attempts_settlement_check
      AFTER INSERT OR UPDATE ON payment_attempts
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION payment_attempts_settlement_check();
  `);
}

export async function down(knex) {
  await knex.raw(`
    ALTER TABLE orders DROP CONSTRAINT orders_settled_by_fk;
    DROP TABLE payment_attempts;
    DROP FUNCTION payment_attempts_settlement_check();
    DROP FUNCTION payment_attempts_guard();
    DROP TABLE orders;
    DROP FUNCTION orders_after_update();
    DROP FUNCTION orders_guard_update();
    DROP FUNCTION orders_after_insert();
    DROP FUNCTION orders_before_insert();
    DROP FUNCTION reservation_interval();
  `);
}
