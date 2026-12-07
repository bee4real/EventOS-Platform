import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, migrationCount, rollbackNewerThan } from './test-db.js';

const TABLES = [
  'account_recovery_codes',
  'account_setup_codes',
  'activity_log',
  'analytics_reports',
  'check_ins',
  'conversation_reads',
  'conversations',
  'event_categories',
  'event_images',
  'event_sessions',
  'event_staff',
  'events',
  'knex_migrations',
  'knex_migrations_lock',
  'media',
  'messages',
  'mpesa_callbacks',
  'notification_outbox',
  'notification_preferences',
  'orders',
  'organiser_applications',
  'organiser_follows',
  'organiser_members',
  'organiser_profiles',
  'payment_attempts',
  'scan_attempts',
  'session_staff',
  'sessions',
  'ticket_transfers',
  'ticket_types',
  'tickets',
  'top_pick_requests',
  'top_picks',
  'users',
];
const VIEWS = [
  'analytics_check_ins',
  'analytics_event_cash',
  'analytics_event_revenue',
  'analytics_events',
  'analytics_orders',
  'analytics_scan_attempts',
  'analytics_ticket_types',
  'analytics_tickets',
];
const BASE_TABLES = [
  'users',
  'events',
  'event_staff',
  'ticket_types',
  'orders',
  'payment_attempts',
  'tickets',
  'check_ins',
  'scan_attempts',
];
// Authentication tables (migration 007): no access at all for the analytics role.
const AUTH_TABLES = ['sessions', 'account_setup_codes', 'account_recovery_codes'];
// Tables added by the demo-feedback migrations (013 onwards).
const AFTER_012_TABLES = [
  'activity_log',
  'event_categories',
  'event_images',
  'media',
  'organiser_follows',
  'organiser_members',
  'organiser_profiles',
  'ticket_transfers',
  'conversations',
  'conversation_reads',
  'messages',
  'notification_outbox',
  'notification_preferences',
  'event_sessions',
  'session_staff',
  'organiser_applications',
  'top_picks',
  'top_pick_requests',
];
const ALL_PRIVILEGES = 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';

let db;
beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

const relations = async (kind) =>
  (
    await db.raw(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'eventos' AND c.relkind = ? ORDER BY 1`,
      [kind],
    )
  ).rows.map((r) => r.relname);

// Regression guard for migration 001's defect: knex.raw() turns an unescaped "?" into a
// positional binding, which PostgreSQL then stores as "$1", "$2"... Declarative schema
// definitions (constraints, indexes, views, column defaults, trigger definitions) never
// legitimately contain such parameters. Function bodies are deliberately NOT scanned:
// PL/pgSQL and SQL functions may use $1-style parameter references legitimately.
const PLACEHOLDER = /\$\d/;

async function definitionsWithPlaceholders() {
  const { rows } = await db.raw(`
    SELECT 'constraint' AS kind, conrelid::regclass::text || '.' || conname AS name,
           pg_get_constraintdef(oid) AS def
      FROM pg_constraint WHERE connamespace = 'eventos'::regnamespace
    UNION ALL
    SELECT 'index', indexname, indexdef FROM pg_indexes WHERE schemaname = 'eventos'
    UNION ALL
    SELECT 'view', c.relname, pg_get_viewdef(c.oid)
      FROM pg_class c WHERE c.relnamespace = 'eventos'::regnamespace AND c.relkind = 'v'
    UNION ALL
    SELECT 'default', d.adrelid::regclass::text || '.' || a.attname, pg_get_expr(d.adbin, d.adrelid)
      FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      JOIN pg_class c ON c.oid = d.adrelid
     WHERE c.relnamespace = 'eventos'::regnamespace
    UNION ALL
    SELECT 'trigger', t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid)
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = 'eventos'::regnamespace AND NOT t.tgisinternal`);
  expect(rows.length).toBeGreaterThan(200); // the scan really covers the schema
  return rows.filter((r) => PLACEHOLDER.test(r.def)).map((r) => `${r.kind} ${r.name}`);
}

describe('migrations 001–latest', () => {
  it('create exactly the expected tables and views in the eventos schema', async () => {
    expect(await relations('r')).toEqual(TABLES);
    expect(await relations('v')).toEqual(VIEWS);
    const [completed] = await db.migrate.list();
    expect(completed).toHaveLength(await migrationCount(db));
  });

  it('add the callback inbox (010): dedupe index, no analytics access, clean rollback', async () => {
    const indexes = (
      await db.raw(
        "SELECT indexname FROM pg_indexes WHERE schemaname = 'eventos' AND tablename = 'mpesa_callbacks' ORDER BY 1",
      )
    ).rows.map((r) => r.indexname);
    expect(indexes).toEqual([
      'mpesa_callbacks_dedupe_key',
      'mpesa_callbacks_pkey',
      'mpesa_callbacks_unprocessed_idx',
    ]);
    const { rows } = await db.raw(
      "SELECT has_table_privilege('eventos_analytics_ro', 'eventos.mpesa_callbacks', ?) AS ok, (SELECT relacl::text FROM pg_class WHERE oid = 'eventos.mpesa_callbacks'::regclass) AS acl",
      [ALL_PRIVILEGES],
    );
    expect(rows[0].ok).toBe(false);
    expect(
      rows[0].acl
        .replace(/[{}]/g, '')
        .split(',')
        .map((e) => e.split('=')[0]),
    ).toEqual(['eventos_app']);

    await rollbackNewerThan(db, '20261114000012_account_recovery_codes.js');
    await db.migrate.down(); // 012
    await db.migrate.down(); // 011
    await db.migrate.down(); // 010
    expect((await db.migrate.list())[0]).toHaveLength(9);
    expect(await relations('r')).not.toContain('mpesa_callbacks');
    await db.migrate.up(); // 010
    await db.migrate.up(); // 011
    await db.migrate.up(); // 012
    await db.migrate.latest();
    expect(await relations('r')).toEqual(TABLES);
  });

  it('add the optional ticket-type description (009) and remove only it on rollback', async () => {
    const descriptionColumn = async () =>
      (
        await db.raw(
          `SELECT a.attnotnull AS not_null,
                  (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
                    WHERE c.conname = 'ticket_types_description_check') AS def
             FROM pg_attribute a
            WHERE a.attrelid = 'eventos.ticket_types'::regclass AND a.attname = 'description'
              AND NOT a.attisdropped`,
        )
      ).rows;
    expect(await descriptionColumn()).toEqual([
      {
        not_null: false,
        def: 'CHECK (((description IS NULL) OR ((length(btrim(description)) >= 1) AND (length(btrim(description)) <= 500))))',
      },
    ]);
    // Counted after rolling back newer migrations (015 adds ticket_types columns too).
    await rollbackNewerThan(db, '20261114000012_account_recovery_codes.js');
    const columnsBefore = await db.raw(
      `SELECT count(*)::int AS n FROM pg_attribute
        WHERE attrelid = 'eventos.ticket_types'::regclass AND attnum > 0 AND NOT attisdropped`,
    );
    await db.migrate.down(); // 012
    await db.migrate.down(); // 011
    await db.migrate.down(); // 010
    await db.migrate.down(); // 009
    expect((await db.migrate.list())[0]).toHaveLength(8);
    expect(await descriptionColumn()).toEqual([]);
    const columnsAfter = await db.raw(
      `SELECT count(*)::int AS n FROM pg_attribute
        WHERE attrelid = 'eventos.ticket_types'::regclass AND attnum > 0 AND NOT attisdropped`,
    );
    expect(columnsAfter.rows[0].n).toBe(columnsBefore.rows[0].n - 1);

    await db.migrate.up(); // 009
    await db.migrate.up(); // 010
    await db.migrate.up(); // 011
    await db.migrate.up(); // 012
    await db.migrate.latest();
    expect(await descriptionColumn()).toHaveLength(1);
  });

  it('leave no Knex placeholder substitutions in declarative schema definitions', async () => {
    expect(await definitionsWithPlaceholders()).toEqual([]);
  });

  it('grant the analytics role SELECT on the analytics views only', async () => {
    const can = async (object, privilege) =>
      (
        await db.raw('SELECT has_table_privilege(?, ?, ?) AS ok', [
          'eventos_analytics_ro',
          `eventos.${object}`,
          privilege,
        ])
      ).rows[0].ok;
    for (const view of [...VIEWS, 'analytics_reports'])
      expect(await can(view, 'SELECT')).toBe(true);
    for (const table of BASE_TABLES) expect(await can(table, 'SELECT')).toBe(false);
    for (const object of ['analytics_reports', 'analytics_orders']) {
      expect(await can(object, 'INSERT')).toBe(false);
      expect(await can(object, 'UPDATE')).toBe(false);
    }
  });

  it('give the analytics role and PUBLIC no privileges on the authentication tables', async () => {
    for (const table of AUTH_TABLES) {
      const { rows } = await db.raw(
        `SELECT has_table_privilege('eventos_analytics_ro', ?, ?) AS analytics,
                (SELECT relacl::text FROM pg_class WHERE oid = ?::regclass) AS acl`,
        [`eventos.${table}`, ALL_PRIVILEGES, `eventos.${table}`],
      );
      expect(rows[0].analytics).toBe(false);
      // Only the owner appears in the ACL: no grants to PUBLIC ("=...") or any other role.
      const grantees = rows[0].acl
        .replace(/[{}]/g, '')
        .split(',')
        .map((entry) => entry.split('=')[0]);
      expect(grantees).toEqual(['eventos_app']);
    }
  });

  it('roll back 008 to the exact previous phone constraint (NOT VALID), even with phone data', async () => {
    const phoneConstraint = async () =>
      (
        await db.raw(
          `SELECT pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
            WHERE conname = 'users_phone_check' AND conrelid = 'eventos.users'::regclass`,
        )
      ).rows;
    const [withPhone] = await db('users')
      .insert({
        email: `rollback.${Date.now()}@example.test`,
        full_name: 'Rollback Test',
        password_hash: 'not-a-real-hash',
        role: 'attendee',
        phone: '+254700000009',
      })
      .returning('id');

    await rollbackNewerThan(db, '20261114000012_account_recovery_codes.js');
    await db.migrate.down(); // 012
    await db.migrate.down(); // 011
    await db.migrate.down(); // 010
    await db.migrate.down(); // 009
    await db.migrate.down(); // 008
    expect((await db.migrate.list())[0]).toHaveLength(7);
    expect(await phoneConstraint()).toEqual([
      // pg_get_constraintdef appends "NOT VALID" for unvalidated constraints.
      {
        def: String.raw`CHECK ((phone ~ '^\+$1[0-9]{9,15}$'::text)) NOT VALID`,
        convalidated: false,
      },
    ]);
    // The detector catches the restored defect, proving the regression check works.
    expect(await definitionsWithPlaceholders()).toEqual(['constraint users.users_phone_check']);
    // No data was changed by the rollback.
    expect((await db('users').where({ id: withPhone.id }).first()).phone).toBe('+254700000009');

    await db.migrate.up(); // 008
    await db.migrate.up(); // 009
    await db.migrate.up(); // 010
    await db.migrate.up(); // 011
    await db.migrate.up(); // 012
    await db.migrate.latest();
    expect(await phoneConstraint()).toEqual([
      { def: String.raw`CHECK ((phone ~ '^\+?[0-9]{9,15}$'::text))`, convalidated: true },
    ]);
    expect(await definitionsWithPlaceholders()).toEqual([]);
  });

  it('roll back migration 007 (after 012 to 008), leaving 001–006 intact, and re-apply it', async () => {
    await rollbackNewerThan(db, '20261114000012_account_recovery_codes.js');
    await db.migrate.down(); // 012
    await db.migrate.down(); // 011
    await db.migrate.down(); // 010
    await db.migrate.down(); // 009
    await db.migrate.down(); // 008
    await db.migrate.down(); // 007
    const [completed] = await db.migrate.list();
    expect(completed).toHaveLength(6);
    const tables = await relations('r');
    for (const table of AUTH_TABLES) expect(tables).not.toContain(table);
    expect(tables).toEqual(
      TABLES.filter((t) => ![...AUTH_TABLES, 'mpesa_callbacks', ...AFTER_012_TABLES].includes(t)),
    );
    const { rows } = await db.raw(
      `SELECT count(*)::int AS n FROM pg_proc
        WHERE pronamespace = 'eventos'::regnamespace
          AND proname IN ('sessions_guard_update', 'account_setup_codes_guard')`,
    );
    expect(rows[0].n).toBe(0);

    await db.migrate.up(); // 007
    await db.migrate.up(); // 008
    await db.migrate.up(); // 009
    await db.migrate.up(); // 010
    await db.migrate.up(); // 011
    await db.migrate.up(); // 012
    await db.migrate.latest();
    expect(await relations('r')).toEqual(TABLES);
    expect((await db.migrate.list())[0]).toHaveLength(await migrationCount(db));
  });

  it('do not let other roles execute any schema function', async () => {
    const { rows } = await db.raw(
      `SELECT p.oid::regprocedure::text AS fn,
              has_function_privilege('eventos_analytics_ro', p.oid, 'EXECUTE') AS analytics_can_execute
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'eventos'`,
    );
    expect(rows.length).toBeGreaterThan(20);
    expect(rows.filter((r) => r.analytics_can_execute).map((r) => r.fn)).toEqual([]);
  });

  it('roll back completely and re-apply cleanly', async () => {
    await db.migrate.rollback(undefined, true);
    expect(await relations('r')).toEqual(['knex_migrations', 'knex_migrations_lock']);
    expect(await relations('v')).toEqual([]);
    const { rows } = await db.raw(
      `SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'eventos'`,
    );
    expect(rows[0].n).toBe(0);
    // Migration 001's default-privilege change is fully undone (no residue).
    const defaults = await db.raw('SELECT count(*)::int AS n FROM pg_default_acl');
    expect(defaults.rows[0].n).toBe(0);

    await db.migrate.latest();
    expect(await relations('r')).toEqual(TABLES);
    expect(await relations('v')).toEqual(VIEWS);
  });
});
