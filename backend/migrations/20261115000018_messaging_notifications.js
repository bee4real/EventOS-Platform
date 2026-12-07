// 018 — demo-feedback phase 5: conversations (FB-13 attendees, FB-17 gate staff) and the
// notification outbox (FB-23). See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8.
//
// Conversations belong to one event and one participant (an attendee holding a ticket, or a
// gate staff member); the organiser side is the owner and sub-organisers with messages.reply.
// Messages are append-only and record the ACTUAL sender, so the participant always sees who
// on the organiser side wrote. Access rules are enforced by the backend on every request.
//
// notification_outbox: email notifications queued in the same transaction as what caused
// them. dedupe_key is unique, so a repeated payment callback or retried request can never
// queue the same notification twice. Payloads hold ids and short facts only — never QR
// tokens, passwords, setup codes or payment credentials. A background sender delivers them
// (see notifications/), honouring notification_preferences at send time.

const ANALYTICS_ROLE = 'eventos_analytics_ro';
const TABLES = [
  'conversations',
  'messages',
  'conversation_reads',
  'notification_outbox',
  'notification_preferences',
];

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE conversations (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id       uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      kind           text NOT NULL CHECK (kind IN ('attendee', 'staff')),
      participant_id uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      created_at     timestamptz NOT NULL DEFAULT now(),
      last_message_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT conversations_one_per_participant UNIQUE (event_id, kind, participant_id)
    );
    CREATE INDEX conversations_event_idx ON conversations (event_id, last_message_at DESC);
    CREATE INDEX conversations_participant_idx ON conversations (participant_id);

    CREATE TABLE messages (
      id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      conversation_id uuid NOT NULL REFERENCES conversations (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      sender_id       uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      sender_role     text NOT NULL CHECK (sender_role IN ('organiser', 'sub_organiser', 'attendee', 'gate_staff')),
      body            text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX messages_conversation_idx ON messages (conversation_id, id);

    CREATE FUNCTION messages_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      NEW.created_at := now();
      UPDATE conversations SET last_message_at = now() WHERE id = NEW.conversation_id;
      RETURN NEW;
    END $$;
    CREATE TRIGGER messages_before_insert BEFORE INSERT ON messages
      FOR EACH ROW EXECUTE FUNCTION messages_before_insert();
    CREATE TRIGGER messages_forbid_update BEFORE UPDATE ON messages
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER messages_forbid_delete BEFORE DELETE ON messages
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER messages_forbid_truncate BEFORE TRUNCATE ON messages
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- How far each account has read (unread counts).
    CREATE TABLE conversation_reads (
      conversation_id uuid NOT NULL REFERENCES conversations (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      user_id         uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      last_read_id    bigint NOT NULL DEFAULT 0,
      PRIMARY KEY (conversation_id, user_id)
    );

    CREATE TABLE notification_outbox (
      id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      recipient_id uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      kind         text NOT NULL CHECK (kind ~ '^[a-z_]+([.][a-z_]+)+$' AND length(kind) <= 60),
      payload      jsonb NOT NULL DEFAULT '{}'::jsonb
                   CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 4000),
      dedupe_key   text NOT NULL UNIQUE CHECK (length(dedupe_key) <= 200),
      status       text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'sent', 'skipped', 'failed', 'not_configured')),
      attempts     smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
      last_error   text CHECK (length(last_error) <= 100),
      created_at   timestamptz NOT NULL DEFAULT now(),
      sent_at      timestamptz,
      CONSTRAINT notification_outbox_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL))
    );
    CREATE INDEX notification_outbox_pending_idx ON notification_outbox (created_at) WHERE status = 'pending';
    CREATE INDEX notification_outbox_recipient_idx ON notification_outbox (recipient_id, created_at DESC);

    CREATE TABLE notification_preferences (
      user_id uuid NOT NULL REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      kind    text NOT NULL CHECK (kind ~ '^[a-z_]+$' AND length(kind) <= 40),
      enabled boolean NOT NULL,
      PRIMARY KEY (user_id, kind)
    );

    CREATE FUNCTION enqueue_notification(p_recipient uuid, p_kind text, p_payload jsonb, p_dedupe text)
      RETURNS void LANGUAGE sql SET search_path = eventos, pg_temp AS $$
      INSERT INTO notification_outbox (recipient_id, kind, payload, dedupe_key)
      VALUES (p_recipient, p_kind, COALESCE(p_payload, '{}'::jsonb), p_dedupe)
      ON CONFLICT (dedupe_key) DO NOTHING
    $$;

    -- Notifications derived from the server-side activity log, so every path that records an
    -- activity (including database triggers) notifies consistently and exactly once.
    CREATE FUNCTION activity_log_notify() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_owner uuid := NEW.organiser_id;
      v_order orders%ROWTYPE;
      v_payload jsonb := jsonb_build_object('eventId', NEW.event_id, 'activityId', NEW.id) || NEW.details;
      r record;
    BEGIN
      IF NEW.action = 'payment.succeeded' THEN
        SELECT * INTO v_order FROM orders WHERE id = (NEW.details->>'orderId')::uuid;
        IF FOUND THEN
          PERFORM enqueue_notification(v_order.buyer_id,
            CASE WHEN (NEW.details->>'refundDue')::boolean THEN 'ticket.payment_refund_due' ELSE 'ticket.purchased' END,
            v_payload, 'payment:' || NEW.id);
          IF v_owner IS NOT NULL AND NOT COALESCE((NEW.details->>'refundDue')::boolean, false) THEN
            PERFORM enqueue_notification(v_owner, 'organiser.ticket_sold', v_payload, 'sold:' || NEW.id);
          END IF;
        END IF;
      ELSIF NEW.action IN ('ticket.claimed', 'order.cash_recorded') AND v_owner IS NOT NULL THEN
        PERFORM enqueue_notification(v_owner, 'organiser.ticket_sold', v_payload, 'sold:' || NEW.id);
      ELSIF NEW.action = 'ticket.transferred' THEN
        PERFORM enqueue_notification((NEW.details->>'toHolderId')::uuid, 'ticket.received', v_payload, 'received:' || NEW.id);
        IF v_owner IS NOT NULL THEN
          PERFORM enqueue_notification(v_owner, 'organiser.ticket_changed', v_payload, 'changed:' || NEW.id);
        END IF;
      ELSIF NEW.action IN ('event.created', 'event.status_changed', 'event.started_automatically')
            AND v_owner IS NOT NULL THEN
        PERFORM enqueue_notification(v_owner, 'organiser.event_' || split_part(NEW.action, '.', 2), v_payload, 'event:' || NEW.id);
        -- FB-23: followers and past buyers hear about a newly published event, once.
        IF NEW.action = 'event.status_changed' AND NEW.details->>'to' = 'published' THEN
          FOR r IN
            SELECT DISTINCT attendee_id AS id FROM organiser_follows WHERE organiser_id = v_owner
            UNION
            SELECT DISTINCT o.buyer_id FROM orders o JOIN events e ON e.id = o.event_id
             WHERE e.organiser_id = v_owner AND o.status = 'confirmed' AND e.id <> NEW.event_id
          LOOP
            PERFORM enqueue_notification(r.id, 'attendee.new_event', v_payload,
              'new-event:' || NEW.event_id || ':' || r.id);
          END LOOP;
        END IF;
      ELSIF NEW.action = 'account.login' AND NEW.actor_role = 'sub_organiser' AND v_owner IS NOT NULL THEN
        PERFORM enqueue_notification(v_owner, 'organiser.team_login', v_payload, 'login:' || NEW.id);
      ELSIF NEW.action = 'account.login' AND NEW.actor_role = 'gate_staff' THEN
        PERFORM enqueue_notification(NEW.actor_id, 'staff.login', v_payload, 'login:' || NEW.id);
      ELSIF NEW.action = 'entrance.load_warning' THEN
        IF v_owner IS NOT NULL THEN
          PERFORM enqueue_notification(v_owner, 'organiser.entrance_warning', v_payload, 'warn:' || NEW.id);
        END IF;
        FOR r IN SELECT staff_user_id AS id FROM event_staff WHERE event_id = NEW.event_id AND revoked_at IS NULL LOOP
          PERFORM enqueue_notification(r.id, 'staff.entrance_warning', v_payload, 'warn:' || NEW.id || ':' || r.id);
        END LOOP;
      ELSIF NEW.action IN ('ticket.upgrade_started', 'tickets.complimentary_issued') AND v_owner IS NOT NULL THEN
        PERFORM enqueue_notification(v_owner, 'organiser.ticket_changed', v_payload, 'changed:' || NEW.id);
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER activity_log_notify AFTER INSERT ON activity_log
      FOR EACH ROW EXECUTE FUNCTION activity_log_notify();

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
    DROP TRIGGER activity_log_notify ON activity_log;
    DROP FUNCTION activity_log_notify();
    DROP FUNCTION enqueue_notification(uuid, text, jsonb, text);
    DROP TABLE notification_preferences;
    DROP TABLE notification_outbox;
    DROP TABLE conversation_reads;
    DROP TABLE messages;
    DROP FUNCTION messages_before_insert();
    DROP TABLE conversations;
  `);
}
