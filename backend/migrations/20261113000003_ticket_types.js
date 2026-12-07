// 003 — ticket types, capacity enforcement and the inventory counters.
// See docs/analysis/DECISIONS.md (DB-06, DB-14, TKT-01, TKT-03).

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE ticket_types (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id          uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
      price_kes         integer NOT NULL CHECK (price_kes >= 0),          -- 0 = free (TKT-01)
      is_public         boolean NOT NULL DEFAULT true,                    -- TKT-03
      quantity_total    integer NOT NULL CHECK (quantity_total > 0),
      quantity_issued   integer NOT NULL DEFAULT 0 CHECK (quantity_issued >= 0),
      quantity_reserved integer NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0),
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ticket_types_inventory CHECK (quantity_issued + quantity_reserved <= quantity_total),
      CONSTRAINT ticket_types_event_name_key UNIQUE (event_id, name),
      CONSTRAINT ticket_types_id_event_key UNIQUE (id, event_id)
    );

    CREATE TRIGGER ticket_types_set_updated_at BEFORE UPDATE ON ticket_types
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();

    -- The only way the inventory counters may change (DB-14). Called by triggers.
    CREATE FUNCTION adjust_inventory(p_ticket_type_id uuid, p_issued integer, p_reserved integer)
      RETURNS void LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    BEGIN
      PERFORM set_config('eventos.inventory_write', 'on', true);
      UPDATE ticket_types
         SET quantity_issued = quantity_issued + p_issued,
             quantity_reserved = quantity_reserved + p_reserved
       WHERE id = p_ticket_type_id;
      PERFORM set_config('eventos.inventory_write', 'off', true);
    END $$;

    CREATE FUNCTION ticket_types_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_capacity integer;
      v_others   integer;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.quantity_issued <> 0 OR NEW.quantity_reserved <> 0 THEN
          RAISE EXCEPTION 'A new ticket type starts with no issued or reserved tickets'
            USING ERRCODE = 'check_violation';
        END IF;
      ELSE
        IF NEW.event_id IS DISTINCT FROM OLD.event_id THEN
          RAISE EXCEPTION 'A ticket type cannot move to another event' USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW.quantity_issued IS DISTINCT FROM OLD.quantity_issued
            OR NEW.quantity_reserved IS DISTINCT FROM OLD.quantity_reserved)
           AND current_setting('eventos.inventory_write', true) IS DISTINCT FROM 'on' THEN
          RAISE EXCEPTION 'Inventory counters are maintained by the database only'
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;

      -- Capacity (DB-06). Locking the event row serialises concurrent changes to the
      -- same event's ticket types, so two transactions cannot both pass this check.
      IF TG_OP = 'INSERT' OR NEW.quantity_total IS DISTINCT FROM OLD.quantity_total THEN
        SELECT capacity INTO v_capacity FROM events WHERE id = NEW.event_id FOR UPDATE;
        SELECT COALESCE(sum(quantity_total), 0) INTO v_others
          FROM ticket_types WHERE event_id = NEW.event_id AND id <> NEW.id;
        IF v_others + NEW.quantity_total > v_capacity THEN
          RAISE EXCEPTION 'Ticket quantities (%) would exceed the event capacity (%)',
            v_others + NEW.quantity_total, v_capacity USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER ticket_types_guard BEFORE INSERT OR UPDATE ON ticket_types
      FOR EACH ROW EXECUTE FUNCTION ticket_types_guard();

    -- An event's capacity cannot drop below its ticket types' total. The UPDATE already
    -- holds the event row lock, which ticket-type changes also need.
    CREATE FUNCTION events_capacity_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_total integer;
    BEGIN
      SELECT COALESCE(sum(quantity_total), 0) INTO v_total FROM ticket_types WHERE event_id = NEW.id;
      IF v_total > NEW.capacity THEN
        RAISE EXCEPTION 'Capacity (%) cannot be lower than the ticket types'' total (%)',
          NEW.capacity, v_total USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER events_capacity_guard BEFORE UPDATE OF capacity ON events
      FOR EACH ROW EXECUTE FUNCTION events_capacity_guard();
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP TRIGGER events_capacity_guard ON events;
    DROP FUNCTION events_capacity_guard();
    DROP TABLE ticket_types;
    DROP FUNCTION ticket_types_guard();
    DROP FUNCTION adjust_inventory(uuid, integer, integer);
  `);
}
