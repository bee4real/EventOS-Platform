// 011 — integrity rules for stored forecasts and post-event reports (Stage 13, M1).
// See docs/analysis/DECISIONS.md (AN-01, AN-04, AN-06, DB-13, DB-14, Stage 13 D4, U5, U6).
// Adds triggers, one function, one CHECK and two partial unique indexes on analytics_reports.
// Grants nothing to anyone: the analytics read-only role's privileges are unchanged.
// No "?" characters: knex.raw() would treat them as placeholders (see migration 008).

export async function up(knex) {
  await knex.raw(`
    -- 1. Stored reports are append-only audit records (as check_ins; DB-14).
    CREATE TRIGGER analytics_reports_forbid_update BEFORE UPDATE ON analytics_reports
      FOR EACH ROW EXECUTE FUNCTION forbid_update();
    CREATE TRIGGER analytics_reports_forbid_delete BEFORE DELETE ON analytics_reports
      FOR EACH ROW EXECUTE FUNCTION forbid_delete();
    CREATE TRIGGER analytics_reports_forbid_truncate BEFORE TRUNCATE ON analytics_reports
      FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate();

    -- 2. At most one post-event report per event.
    CREATE UNIQUE INDEX analytics_reports_one_post_event_key
      ON analytics_reports (event_id) WHERE stage = 'post_event';

    -- 3. Every forecast carries a SHA-256 input fingerprint; identical inputs are stored once.
    ALTER TABLE analytics_reports ADD CONSTRAINT analytics_reports_pre_event_fingerprint
      CHECK (stage <> 'pre_event' OR coalesce((metrics ->> 'inputFingerprint') ~ '^[0-9a-f]{64}$', false));
    CREATE UNIQUE INDEX analytics_reports_pre_event_fingerprint_key
      ON analytics_reports (event_id, (metrics ->> 'inputFingerprint')) WHERE stage = 'pre_event';

    -- 4. Insert rules.
    CREATE FUNCTION analytics_reports_guard_insert() RETURNS trigger
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_event  events%ROWTYPE;
      v_frozen uuid;
    BEGIN
      -- Fresh snapshots per statement are required to see check-ins saved while we waited.
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Analytics reports must be written in a READ COMMITTED transaction'
          USING ERRCODE = 'check_violation';
      END IF;

      -- FOR NO KEY UPDATE conflicts with the FOR SHARE lock every scan transaction holds on
      -- its event (Stage 11), and with event updates, so a forecast and a check-in (or a
      -- status change) for the same event are serialised.
      SELECT * INTO v_event FROM events WHERE id = NEW.event_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Event not found' USING ERRCODE = 'foreign_key_violation';
      END IF;

      IF NEW.is_synthetic IS DISTINCT FROM v_event.is_synthetic THEN
        RAISE EXCEPTION 'A report''s synthetic flag must match its event'
          USING ERRCODE = 'check_violation';
      END IF;

      -- Server time at insertion (after the lock), never a client value or transaction start.
      NEW.generated_at := clock_timestamp();
      NEW.created_at := NEW.generated_at;

      IF NEW.stage = 'pre_event' THEN
        -- Freeze (U5): no forecast once the event has started or any check-in is saved.
        IF v_event.status <> 'published'
           OR NEW.generated_at >= v_event.starts_at
           OR EXISTS (SELECT 1 FROM check_ins WHERE event_id = NEW.event_id) THEN
          RAISE EXCEPTION 'Forecasts can only be made for a published event before it starts and before any check-in'
            USING ERRCODE = 'check_violation';
        END IF;

      ELSIF NEW.stage = 'post_event' THEN
        IF v_event.status <> 'completed' THEN
          RAISE EXCEPTION 'Post-event reports need a completed event'
            USING ERRCODE = 'check_violation';
        END IF;
        -- The frozen forecast: the latest forecast saved before the (current) start time.
        -- Forecasts saved after the first check-in cannot exist (rule above + the lock).
        SELECT id INTO v_frozen FROM analytics_reports
         WHERE event_id = NEW.event_id AND stage = 'pre_event'
           AND generated_at < v_event.starts_at
         ORDER BY generated_at DESC, id DESC
         LIMIT 1;
        IF v_frozen IS NULL THEN
          RAISE EXCEPTION 'No forecast was made before this event started, so there is nothing to compare'
            USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW.metrics ->> 'forecastReportId') IS DISTINCT FROM v_frozen::text THEN
          RAISE EXCEPTION 'A post-event report must reference the frozen pre-event forecast'
            USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    -- Defence in depth: migration 001's default privileges already withhold EXECUTE from
    -- PUBLIC; this makes it explicit. No role is granted EXECUTE.
    REVOKE ALL ON FUNCTION analytics_reports_guard_insert() FROM PUBLIC;

    CREATE TRIGGER analytics_reports_guard_insert BEFORE INSERT ON analytics_reports
      FOR EACH ROW EXECUTE FUNCTION analytics_reports_guard_insert();
  `);
}

// Removes only M1's objects, in reverse order. No row is changed or deleted.
export async function down(knex) {
  await knex.raw(`
    DROP TRIGGER analytics_reports_guard_insert ON analytics_reports;
    DROP FUNCTION analytics_reports_guard_insert();
    DROP INDEX analytics_reports_pre_event_fingerprint_key;
    ALTER TABLE analytics_reports DROP CONSTRAINT analytics_reports_pre_event_fingerprint;
    DROP INDEX analytics_reports_one_post_event_key;
    DROP TRIGGER analytics_reports_forbid_truncate ON analytics_reports;
    DROP TRIGGER analytics_reports_forbid_delete ON analytics_reports;
    DROP TRIGGER analytics_reports_forbid_update ON analytics_reports;
  `);
}
