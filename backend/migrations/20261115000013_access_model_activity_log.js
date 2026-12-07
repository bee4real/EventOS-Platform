// 013 — demo-feedback phase 0: the extended access model and the server-side activity log.
// See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8 (FB-14 sub-organisers, FB-15 live activity, FB-25 admin).
//
// Roles: 'sub_organiser' (an organiser's authorised team member, FB-14) and 'admin' (platform
// administrator, FB-25) are added. Both are intentional additions to the Chapter 4 role model.
//
// Sub-organisers act on behalf of their organiser. Existing ownership columns (for example
// event_staff.assigned_by, orders.issued_by, account_setup_codes.created_by) keep the OWNING
// organiser, so every existing foreign key and trigger is unchanged; the account that
// actually acted is recorded in activity_log in the same transaction (and in orders.acted_by).

const ANALYTICS_ROLE = 'eventos_analytics_ro';
const ROLES = `'organiser', 'gate_staff', 'attendee', 'sub_organiser', 'admin'`;

// Permissions an organiser can grant a sub-organiser (FB-14). Owner-only operations —
// creating or cancelling events, managing the team, the public profile and account security
// settings — are deliberately NOT grantable.
export const MEMBER_PERMISSIONS = [
  'events.edit',
  'events.status',
  'tickets.complimentary',
  'tickets.manage',
  'staff.manage',
  'analytics.view',
  'messages.reply',
];

export async function up(knex) {
  const permissions = MEMBER_PERMISSIONS.map((p) => `'${p}'`).join(', ');
  await knex.raw(`
    ALTER TABLE users DROP CONSTRAINT users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN (${ROLES}));

    -- Setup codes: gate staff and sub-organisers (created by an organiser), organisers
    -- (created by an administrator after an approved application, FB-25) and attendees
    -- registered by gate staff at the door (FB-16).
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_user_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_user_role_check
      CHECK (user_role IN ('gate_staff', 'sub_organiser', 'organiser', 'attendee'));
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_creator_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_creator_role_check
      CHECK (creator_role IN ('organiser', 'admin', 'gate_staff'));
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_role_pairs CHECK (
      (creator_role = 'organiser' AND user_role IN ('gate_staff', 'sub_organiser'))
      OR (creator_role = 'admin' AND user_role = 'organiser')
      OR (creator_role = 'gate_staff' AND user_role = 'attendee'));

    ALTER TABLE account_recovery_codes DROP CONSTRAINT account_recovery_codes_user_role_check;
    ALTER TABLE account_recovery_codes ADD CONSTRAINT account_recovery_codes_user_role_check
      CHECK (user_role IN (${ROLES}));

    -- FB-14: an organiser's authorised sub-organisers. A new row per grant; at most one active
    -- grant per member; a member account always belongs to the same organiser; never deleted.
    CREATE TABLE organiser_members (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organiser_id   uuid NOT NULL,
      organiser_role text NOT NULL DEFAULT 'organiser' CHECK (organiser_role = 'organiser'),
      member_id      uuid NOT NULL,
      member_role    text NOT NULL DEFAULT 'sub_organiser' CHECK (member_role = 'sub_organiser'),
      permissions    text[] NOT NULL
                     CHECK (cardinality(permissions) BETWEEN 1 AND ${MEMBER_PERMISSIONS.length}
                            AND permissions <@ ARRAY[${permissions}]::text[]),
      granted_at     timestamptz NOT NULL DEFAULT now(),
      revoked_at     timestamptz,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT organiser_members_organiser_fk FOREIGN KEY (organiser_id, organiser_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT organiser_members_member_fk FOREIGN KEY (member_id, member_role)
        REFERENCES users (id, role) ON UPDATE RESTRICT ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX organiser_members_one_active_key ON organiser_members (member_id)
      WHERE revoked_at IS NULL;
    CREATE INDEX organiser_members_organiser_idx ON organiser_members (organiser_id);
    CREATE TRIGGER organiser_members_set_updated_at BEFORE UPDATE ON organiser_members
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    CREATE FUNCTION organiser_members_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.revoked_at IS NOT NULL THEN
          RAISE EXCEPTION 'A new grant cannot already be revoked' USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (SELECT 1 FROM organiser_members
                    WHERE member_id = NEW.member_id AND organiser_id <> NEW.organiser_id) THEN
          RAISE EXCEPTION 'A sub-organiser account belongs to one organiser only'
            USING ERRCODE = 'check_violation';
        END IF;
        NEW.granted_at := now();
        RETURN NEW;
      END IF;
      IF NEW.organiser_id IS DISTINCT FROM OLD.organiser_id OR NEW.member_id IS DISTINCT FROM OLD.member_id
         OR NEW.granted_at IS DISTINCT FROM OLD.granted_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'A grant''s owner and member cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF OLD.revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'A revoked grant cannot change' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.revoked_at IS NOT NULL THEN
        NEW.revoked_at := now();
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER organiser_members_guard BEFORE INSERT OR UPDATE ON organiser_members
      FOR EACH ROW EXECUTE FUNCTION organiser_members_guard();
    CREATE TRIGGER organiser_members_forbid_delete BEFORE DELETE ON organiser_members
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER organiser_members_forbid_truncate BEFORE TRUNCATE ON organiser_members
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- Who may act for an event's organiser: the owner, or an active sub-organiser of the
    -- owner holding the given permission (NULL permission = owner only).
    CREATE FUNCTION is_event_manager(p_event_id uuid, p_user_id uuid, p_permission text)
      RETURNS boolean LANGUAGE sql STABLE SET search_path = eventos, pg_temp AS $$
      SELECT EXISTS (
        SELECT 1 FROM events e WHERE e.id = p_event_id AND (
          e.organiser_id = p_user_id
          OR (p_permission IS NOT NULL AND EXISTS (
                SELECT 1 FROM organiser_members m
                 WHERE m.organiser_id = e.organiser_id AND m.member_id = p_user_id
                   AND m.revoked_at IS NULL AND p_permission = ANY (m.permissions)))))
    $$;

    -- FB-15: the organiser's live activity feed and the platform audit trail. Written only by
    -- the backend (services and the triggers below), append-only, timestamped by the database.
    CREATE TABLE activity_log (
      id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      occurred_at  timestamptz NOT NULL DEFAULT now(),
      organiser_id uuid REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      event_id     uuid REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      actor_id     uuid REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      actor_role   text CHECK (actor_role IN (${ROLES}, 'system')),
      action       text NOT NULL CHECK (action ~ '^[a-z_]+([.][a-z_]+)+$' AND length(action) <= 60),
      details      jsonb NOT NULL DEFAULT '{}'::jsonb
                   CHECK (jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 4000)
    );
    CREATE INDEX activity_log_organiser_idx ON activity_log (organiser_id, id DESC);
    CREATE INDEX activity_log_event_idx ON activity_log (event_id, id DESC);
    CREATE INDEX activity_log_actor_idx ON activity_log (actor_id, id DESC);

    CREATE FUNCTION activity_log_before_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      NEW.occurred_at := now();
      RETURN NEW;
    END $$;
    CREATE TRIGGER activity_log_before_insert BEFORE INSERT ON activity_log
      FOR EACH ROW EXECUTE FUNCTION activity_log_before_insert();
    CREATE TRIGGER activity_log_forbid_update BEFORE UPDATE ON activity_log
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER activity_log_forbid_delete BEFORE DELETE ON activity_log
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER activity_log_forbid_truncate BEFORE TRUNCATE ON activity_log
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    CREATE FUNCTION log_event_activity(p_event_id uuid, p_actor_id uuid, p_actor_role text,
                                       p_action text, p_details jsonb)
      RETURNS void LANGUAGE sql SET search_path = eventos, pg_temp AS $$
      INSERT INTO activity_log (organiser_id, event_id, actor_id, actor_role, action, details)
      SELECT e.organiser_id, e.id, p_actor_id, p_actor_role, p_action, COALESCE(p_details, '{}'::jsonb)
        FROM events e WHERE e.id = p_event_id
    $$;

    -- Activity that the database can attribute with certainty is logged by triggers, so it
    -- can never be skipped or forged by application code: admissions, rejected scans and
    -- payment outcomes.
    CREATE FUNCTION check_ins_log_activity() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM log_event_activity(NEW.event_id, NEW.gate_staff_id, 'gate_staff', 'ticket.admitted',
        jsonb_build_object('ticketId', NEW.ticket_id, 'entrance', NEW.entrance_label));
      RETURN NULL;
    END $$;
    CREATE TRIGGER check_ins_log_activity AFTER INSERT ON check_ins
      FOR EACH ROW EXECUTE FUNCTION check_ins_log_activity();

    CREATE FUNCTION scan_attempts_log_activity() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.outcome <> 'accepted' THEN
        PERFORM log_event_activity(NEW.event_id, NEW.gate_staff_id, 'gate_staff', 'scan.rejected',
          jsonb_build_object('outcome', NEW.outcome, 'entrance', NEW.entrance_label));
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER scan_attempts_log_activity AFTER INSERT ON scan_attempts
      FOR EACH ROW EXECUTE FUNCTION scan_attempts_log_activity();

    CREATE FUNCTION payment_attempts_log_activity() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_order orders%ROWTYPE;
    BEGIN
      IF NEW.status IS NOT DISTINCT FROM OLD.status
         OR NEW.status NOT IN ('succeeded', 'failed', 'cancelled', 'timed_out') THEN
        RETURN NULL;
      END IF;
      SELECT * INTO v_order FROM orders WHERE id = NEW.order_id;
      PERFORM log_event_activity(v_order.event_id, v_order.buyer_id, 'attendee',
        'payment.' || NEW.status,
        jsonb_build_object('orderId', v_order.id, 'amountKes', NEW.amount_kes,
                           'quantity', v_order.quantity, 'refundDue', NEW.refund_due));
      RETURN NULL;
    END $$;
    CREATE TRIGGER payment_attempts_log_activity AFTER UPDATE OF status ON payment_attempts
      FOR EACH ROW EXECUTE FUNCTION payment_attempts_log_activity();

    CREATE FUNCTION orders_log_free_claim() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      IF NEW.kind = 'free_claim' THEN
        PERFORM log_event_activity(NEW.event_id, NEW.buyer_id, 'attendee', 'ticket.claimed',
          jsonb_build_object('orderId', NEW.id, 'ticketTypeId', NEW.ticket_type_id));
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER orders_log_free_claim AFTER INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_log_free_claim();

    REVOKE ALL ON organiser_members, activity_log FROM PUBLIC;
  `);
  // DO blocks cannot take bind parameters; ANALYTICS_ROLE is a fixed constant above.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON organiser_members, activity_log FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

// The restored CHECKs are added NOT VALID (as in 008): validating them against rows that use
// the new roles would make rollback impossible; no data is changed or removed.
export async function down(knex) {
  await knex.raw(`
    DROP TRIGGER orders_log_free_claim ON orders;
    DROP FUNCTION orders_log_free_claim();
    DROP TRIGGER payment_attempts_log_activity ON payment_attempts;
    DROP FUNCTION payment_attempts_log_activity();
    DROP TRIGGER scan_attempts_log_activity ON scan_attempts;
    DROP FUNCTION scan_attempts_log_activity();
    DROP TRIGGER check_ins_log_activity ON check_ins;
    DROP FUNCTION check_ins_log_activity();
    DROP FUNCTION log_event_activity(uuid, uuid, text, text, jsonb);
    DROP TABLE activity_log;
    DROP FUNCTION activity_log_before_insert();
    DROP FUNCTION is_event_manager(uuid, uuid, text);
    DROP TABLE organiser_members;
    DROP FUNCTION organiser_members_guard();

    ALTER TABLE account_recovery_codes DROP CONSTRAINT account_recovery_codes_user_role_check;
    ALTER TABLE account_recovery_codes ADD CONSTRAINT account_recovery_codes_user_role_check
      CHECK (user_role IN ('organiser', 'gate_staff', 'attendee')) NOT VALID;
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_role_pairs;
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_creator_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_creator_role_check
      CHECK (creator_role = 'organiser') NOT VALID;
    ALTER TABLE account_setup_codes DROP CONSTRAINT account_setup_codes_user_role_check;
    ALTER TABLE account_setup_codes ADD CONSTRAINT account_setup_codes_user_role_check
      CHECK (user_role = 'gate_staff') NOT VALID;
    ALTER TABLE users DROP CONSTRAINT users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check
      CHECK (role IN ('organiser', 'gate_staff', 'attendee')) NOT VALID;
  `);
}
