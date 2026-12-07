// 016 — demo-feedback phase 3: automatic Published -> Ongoing (FB-06).
// See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8. Ongoing -> Completed is NOT automatic: when the end
// time passes the event is flagged for the organiser to confirm (gate staff may still be
// working), and confirmation revokes gate access (FB-08, in the backend service).
//
// advance_event_lifecycle() starts every Published event whose start time has passed. It is
// database-backed time evaluation: the backend calls it at startup, every 30 seconds and
// before lifecycle-sensitive reads, so it never depends on a browser timer, and a changed
// start time is simply evaluated at the next call. Rows another transaction is holding are
// skipped (SKIP LOCKED) and picked up next time. Each automatic start is in the activity log.

export async function up(knex) {
  await knex.raw(`
    CREATE FUNCTION advance_event_lifecycle() RETURNS integer
      LANGUAGE plpgsql SET search_path = eventos, pg_temp AS $$
    DECLARE
      v_count integer;
    BEGIN
      WITH due AS (
        SELECT id FROM events
         WHERE status = 'published' AND starts_at <= now()
         FOR UPDATE SKIP LOCKED
      ), started AS (
        UPDATE events e SET status = 'ongoing' FROM due WHERE e.id = due.id
        RETURNING e.id, e.organiser_id
      ), logged AS (
        INSERT INTO activity_log (organiser_id, event_id, actor_id, actor_role, action, details)
        SELECT organiser_id, id, NULL, 'system', 'event.started_automatically', '{}'::jsonb FROM started
        RETURNING 1
      )
      SELECT count(*) INTO v_count FROM logged;
      RETURN v_count;
    END $$;
    REVOKE ALL ON FUNCTION advance_event_lifecycle() FROM PUBLIC;
  `);
}

export async function down(knex) {
  await knex.raw('DROP FUNCTION advance_event_lifecycle();');
}
