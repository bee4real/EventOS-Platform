// Stage 13 M1 (migration 011): integrity of stored forecasts and post-event reports, the
// freeze under concurrency (C1-C8), permissions and reversibility. TEST database only; all
// data is synthetic.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createConfirmedOrder,
  createEvent,
  createTicketType,
  createUser,
  expectDbError,
  sleep,
} from './fixtures.js';
import { createTestDb, migrationCount, rollbackNewerThan } from './test-db.js';

const CHECK = '23514';
const UNIQUE = '23505';
const RESTRICT = '23001';
const M1 = '20261114000011_analytics_reports_integrity.js';

let db;
let other; // a second pool, so two transactions can run at once
let organiser;

beforeAll(async () => {
  db = createTestDb();
  other = createTestDb();
  organiser = await createUser(db, 'organiser');
});
afterAll(async () => {
  await db.destroy();
  await other.destroy();
});

const fingerprint = () => randomBytes(32).toString('hex');

const report = (eventId, stage, metrics = {}, extra = {}) => ({
  event_id: eventId,
  stage,
  metrics: stage === 'pre_event' ? { inputFingerprint: fingerprint(), ...metrics } : metrics,
  model_version: 'baseline-rate-v1',
  is_synthetic: true,
  ...extra,
});

const insertReport = (conn, row) =>
  conn('analytics_reports').insert(row).returning(['id', 'generated_at', 'created_at']);

// Knex query builders run only when awaited; this sends the query now (so it can be
// observed waiting for a lock while the test does other things).
const start = (query) => Promise.resolve(query);

// A published synthetic event with one free ticket type, and an assigned gate-staff member.
async function eventWithGate({ status = 'published' } = {}) {
  const eventId = await createEvent(db, organiser, { status });
  const type = await createTicketType(db, eventId, { priceKes: 0, total: 20 });
  const staffId = await createUser(db, 'gate_staff');
  const [assignment] = await db('event_staff')
    .insert({ event_id: eventId, staff_user_id: staffId, assigned_by: organiser })
    .returning('id');
  const ticket = async () =>
    (
      await createConfirmedOrder(db, {
        kind: 'free_claim',
        buyerId: await createUser(db, 'attendee'),
        ticketType: type,
      })
    ).tickets[0];
  // Inserts a check-in the way the scan transaction does: event FOR SHARE first.
  const checkIn = async (trx, ticketId) => {
    await trx.raw('SELECT 1 FROM events WHERE id = ? FOR SHARE', [eventId]);
    await trx('check_ins').insert({
      ticket_id: ticketId,
      event_id: eventId,
      assignment_id: assignment.id,
      gate_staff_id: staffId,
      entrance_label: 'Main gate',
    });
  };
  return { eventId, ticket, checkIn };
}

const setStatus = async (eventId, ...statuses) => {
  for (const status of statuses) await db('events').where({ id: eventId }).update({ status });
};

// Resolves once some session is waiting for a lock (the blocked transaction is queued).
async function waitForLockWait() {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await db.raw(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows[0].n > 0) return;
    await sleep(50);
  }
  throw new Error('No transaction started waiting for a lock');
}

// A transaction held open until `release()` is called; `done` settles with its outcome.
function heldTransaction(conn, work) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let ready;
  const started = new Promise((resolve) => (ready = resolve));
  const done = conn
    .transaction(async (trx) => {
      await work(trx);
      ready();
      if ((await gate) === 'rollback') throw new Error('rolled back on purpose');
    })
    .then(
      () => 'committed',
      (error) => {
        ready();
        if (error.message === 'rolled back on purpose') return 'rolled back';
        throw error;
      },
    );
  return { started, done, commit: () => release('commit'), rollback: () => release('rollback') };
}

describe('migration 011 objects and permissions (M1)', () => {
  it('adds exactly its triggers, function, check and indexes', async () => {
    const triggers = await db.raw(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'eventos.analytics_reports'::regclass
          AND NOT tgisinternal ORDER BY 1`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual([
      'analytics_reports_forbid_delete',
      'analytics_reports_forbid_truncate',
      'analytics_reports_forbid_update',
      'analytics_reports_guard_insert',
    ]);
    const fn = await db.raw(
      `SELECT proacl::text AS acl, prosecdef, pg_get_userbyid(proowner) AS owner FROM pg_proc
        WHERE proname = 'analytics_reports_guard_insert' AND pronamespace = 'eventos'::regnamespace`,
    );
    expect(fn.rows).toEqual([
      { acl: '{eventos_app=X/eventos_app}', prosecdef: false, owner: 'eventos_app' },
    ]);
    const indexes = await db.raw(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'eventos'
          AND tablename = 'analytics_reports' ORDER BY 1`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      'analytics_reports_event_stage_idx',
      'analytics_reports_one_post_event_key',
      'analytics_reports_pkey',
      'analytics_reports_pre_event_fingerprint_key',
    ]);
    const constraint = await db.raw(
      `SELECT count(*)::int AS n FROM pg_constraint
        WHERE conname = 'analytics_reports_pre_event_fingerprint'`,
    );
    expect(constraint.rows[0].n).toBe(1);
  });

  it('gives the analytics role no new privileges', async () => {
    const { rows } = await db.raw(
      `SELECT has_function_privilege('eventos_analytics_ro', 'eventos.analytics_reports_guard_insert()', 'EXECUTE') AS execute,
              has_table_privilege('eventos_analytics_ro', 'eventos.analytics_reports', 'INSERT') AS insert,
              has_table_privilege('eventos_analytics_ro', 'eventos.analytics_reports', 'SELECT') AS select`,
    );
    expect(rows[0]).toEqual({ execute: false, insert: false, select: true });
  });
});

describe('forecast (pre_event) rules', () => {
  it('stores a forecast for a published event before it starts, at server time', async () => {
    const { eventId } = await eventWithGate();
    const [row] = await insertReport(
      db,
      report(eventId, 'pre_event', {}, { generated_at: '2000-01-01T00:00:00Z' }),
    );
    expect(Math.abs(Date.now() - row.generated_at.getTime())).toBeLessThan(60_000);
    expect(row.created_at.getTime()).toBe(row.generated_at.getTime());
  });

  it('refuses a synthetic flag that does not match the event', async () => {
    const { eventId } = await eventWithGate();
    await expectDbError(
      insertReport(db, report(eventId, 'pre_event', {}, { is_synthetic: false })),
      CHECK,
      'synthetic flag',
    );
  });

  it.each(['draft', 'ongoing', 'cancelled'])(
    'refuses a forecast for a %s event',
    async (status) => {
      const { eventId } = await eventWithGate({
        status: status === 'ongoing' ? 'published' : status,
      });
      if (status === 'ongoing') await setStatus(eventId, 'ongoing');
      await expectDbError(insertReport(db, report(eventId, 'pre_event')), CHECK, 'published event');
    },
  );

  it('refuses a forecast once the event has started', async () => {
    const { eventId } = await eventWithGate();
    await db('events')
      .where({ id: eventId })
      .update({ starts_at: db.raw("now() - interval '1 minute'") });
    await expectDbError(insertReport(db, report(eventId, 'pre_event')), CHECK, 'before it starts');
  });

  it('C4: refuses a forecast after a check-in has been saved', async () => {
    const { eventId, ticket, checkIn } = await eventWithGate();
    const t = await ticket();
    await db.transaction((trx) => checkIn(trx, t.id));
    await expectDbError(
      insertReport(db, report(eventId, 'pre_event')),
      CHECK,
      'before any check-in',
    );
  });

  it('needs a valid input fingerprint and stores identical inputs only once', async () => {
    const { eventId } = await eventWithGate();
    // Missing key and explicit JSON null (a NULL CHECK result would otherwise pass).
    for (const metrics of [{}, { inputFingerprint: null }]) {
      await expectDbError(
        insertReport(db, { ...report(eventId, 'pre_event'), metrics }),
        CHECK,
        'analytics_reports_pre_event_fingerprint',
      );
    }
    await expectDbError(
      insertReport(db, report(eventId, 'pre_event', { inputFingerprint: 'not-hex' })),
      CHECK,
    );
    const same = fingerprint();
    await insertReport(db, report(eventId, 'pre_event', { inputFingerprint: same }));
    await expectDbError(
      insertReport(db, report(eventId, 'pre_event', { inputFingerprint: same })),
      UNIQUE,
      'analytics_reports_pre_event_fingerprint_key',
    );
  });

  it.each(['REPEATABLE READ', 'SERIALIZABLE'])(
    'C5: refuses writes in %s transactions',
    async (level) => {
      const { eventId } = await eventWithGate();
      await expectDbError(
        db.transaction(async (trx) => {
          await trx.raw(`SET TRANSACTION ISOLATION LEVEL ${level}`);
          await insertReport(trx, report(eventId, 'pre_event'));
        }),
        CHECK,
        'READ COMMITTED',
      );
    },
  );

  it('C6: compares the real insertion time with the start, not the transaction start', async () => {
    const { eventId } = await eventWithGate();
    await db('events')
      .where({ id: eventId })
      .update({ starts_at: db.raw("now() + interval '2 seconds'") });
    await expectDbError(
      db.transaction(async (trx) => {
        await trx.raw('SELECT 1'); // the transaction (and its now()) starts before the start time
        await sleep(2500);
        await insertReport(trx, report(eventId, 'pre_event'));
      }),
      CHECK,
      'before it starts',
    );
  });
});

describe('post-event rules (no forecast-vs-actual without a frozen forecast)', () => {
  async function completedWithForecast() {
    const { eventId } = await eventWithGate();
    const [forecast] = await insertReport(db, report(eventId, 'pre_event'));
    await setStatus(eventId, 'ongoing', 'completed');
    return { eventId, forecastId: forecast.id };
  }

  it('stores one post-event report that references the frozen forecast', async () => {
    const { eventId, forecastId } = await completedWithForecast();
    await insertReport(db, report(eventId, 'post_event', { forecastReportId: forecastId }));
    await expectDbError(
      insertReport(db, report(eventId, 'post_event', { forecastReportId: forecastId })),
      UNIQUE,
      'analytics_reports_one_post_event_key',
    );
  });

  it('refuses a post-event report for an event that is not completed', async () => {
    const { eventId } = await eventWithGate();
    const [forecast] = await insertReport(db, report(eventId, 'pre_event'));
    await setStatus(eventId, 'ongoing');
    await expectDbError(
      insertReport(db, report(eventId, 'post_event', { forecastReportId: forecast.id })),
      CHECK,
      'completed event',
    );
  });

  it('refuses a post-event report when no forecast was made before the start', async () => {
    const { eventId } = await eventWithGate();
    await setStatus(eventId, 'ongoing', 'completed');
    await expectDbError(
      insertReport(db, report(eventId, 'post_event', { forecastReportId: randomUUID() })),
      CHECK,
      'No forecast was made',
    );
  });

  it("refuses a missing, wrong or another event's forecast id", async () => {
    const { eventId } = await completedWithForecast();
    const otherEvent = await completedWithForecast();
    for (const forecastReportId of [undefined, randomUUID(), otherEvent.forecastId]) {
      await expectDbError(
        insertReport(db, report(eventId, 'post_event', { forecastReportId })),
        CHECK,
        'frozen pre-event forecast',
      );
    }
  });

  it('uses the latest forecast before the start, and ignores ones the start has moved past', async () => {
    const { eventId } = await eventWithGate();
    const [first] = await insertReport(db, report(eventId, 'pre_event'));
    await sleep(20);
    const [second] = await insertReport(db, report(eventId, 'pre_event'));
    // The start is moved to between the two forecasts: only the first was made before it.
    const between = new Date((first.generated_at.getTime() + second.generated_at.getTime()) / 2);
    await db('events').where({ id: eventId }).update({ starts_at: between });
    await setStatus(eventId, 'ongoing', 'completed');
    await expectDbError(
      insertReport(db, report(eventId, 'post_event', { forecastReportId: second.id })),
      CHECK,
      'frozen pre-event forecast',
    );
    await insertReport(db, report(eventId, 'post_event', { forecastReportId: first.id }));
  });

  it('makes reports append-only', async () => {
    const { eventId } = await eventWithGate();
    const [row] = await insertReport(db, report(eventId, 'pre_event'));
    await expectDbError(
      db('analytics_reports').where({ id: row.id }).update({ model_version: 'x' }),
      RESTRICT,
      'append-only',
    );
    await expectDbError(
      db('analytics_reports').where({ id: row.id }).del(),
      RESTRICT,
      'cannot be deleted',
    );
    await expectDbError(db.raw('TRUNCATE analytics_reports'), RESTRICT, 'cannot be truncated');
  });
});

describe('the freeze under concurrent transactions (C1-C3, C7, C8)', () => {
  it('C1: a forecast waits for an in-progress check-in, then is refused', async () => {
    const { eventId, ticket, checkIn } = await eventWithGate();
    const t = await ticket();
    const scan = heldTransaction(db, (trx) => checkIn(trx, t.id));
    await scan.started;
    const forecast = insertReport(other, report(eventId, 'pre_event')).then(
      () => 'stored',
      (error) => error,
    );
    await waitForLockWait();
    scan.commit();
    expect(await scan.done).toBe('committed');
    const outcome = await forecast;
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome.code).toBe(CHECK);
    expect(outcome.message).toContain('before any check-in');
  });

  it('C2: a forecast waits for a scan that is rolled back, then is stored', async () => {
    const { eventId, ticket, checkIn } = await eventWithGate();
    const t = await ticket();
    const scan = heldTransaction(db, (trx) => checkIn(trx, t.id));
    await scan.started;
    const forecast = start(insertReport(other, report(eventId, 'pre_event')));
    await waitForLockWait();
    scan.rollback();
    expect(await scan.done).toBe('rolled back');
    expect(await forecast).toHaveLength(1);
  });

  it('C3: a scan waits for an in-progress forecast; the forecast precedes the check-in', async () => {
    const { eventId, ticket, checkIn } = await eventWithGate();
    const t = await ticket();
    let forecastId;
    const forecast = heldTransaction(db, async (trx) => {
      [{ id: forecastId }] = await insertReport(trx, report(eventId, 'pre_event'));
    });
    await forecast.started;
    const scan = other.transaction((trx) => checkIn(trx, t.id));
    await waitForLockWait();
    forecast.commit();
    expect(await forecast.done).toBe('committed');
    await scan;
    // It is the frozen forecast for the post-event report.
    await setStatus(eventId, 'ongoing', 'completed');
    await insertReport(db, report(eventId, 'post_event', { forecastReportId: forecastId }));
  });

  it('C7: a status change and a forecast are serialised in either order', async () => {
    // Status change first (uncommitted): the forecast waits, then is refused (not published).
    const a = await eventWithGate();
    const change = heldTransaction(db, (trx) =>
      trx('events').where({ id: a.eventId }).update({ status: 'ongoing' }),
    );
    await change.started;
    const refused = insertReport(other, report(a.eventId, 'pre_event')).then(
      () => 'stored',
      (error) => error.code,
    );
    await waitForLockWait();
    change.commit();
    await change.done;
    expect(await refused).toBe(CHECK);

    // Forecast first (uncommitted): the status change waits, then both succeed.
    const b = await eventWithGate();
    const forecast = heldTransaction(db, (trx) =>
      insertReport(trx, report(b.eventId, 'pre_event')),
    );
    await forecast.started;
    const update = start(other('events').where({ id: b.eventId }).update({ status: 'ongoing' }));
    await waitForLockWait();
    forecast.commit();
    expect(await forecast.done).toBe('committed');
    expect(await update).toBe(1);
  });

  it('C8: concurrent completions store exactly one post-event report, without deadlock', async () => {
    const { eventId } = await eventWithGate();
    const [forecast] = await insertReport(db, report(eventId, 'pre_event'));
    await setStatus(eventId, 'ongoing', 'completed');
    // Both writers take the per-event advisory lock first, then (via the trigger) the event.
    const write = (conn) =>
      conn
        .transaction(async (trx) => {
          await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [eventId]);
          await insertReport(trx, report(eventId, 'post_event', { forecastReportId: forecast.id }));
        })
        .then(
          () => 'stored',
          (error) => error.code,
        );
    const outcomes = (await Promise.all([write(db), write(other)])).sort();
    expect(outcomes).toEqual([UNIQUE, 'stored']);
    const stored = await db('analytics_reports').where({ event_id: eventId, stage: 'post_event' });
    expect(stored).toHaveLength(1);
  });
});

describe('rollback of migration 011 (reversibility)', () => {
  const privileges = async () =>
    (
      await db.raw(
        `SELECT
           (SELECT json_agg(t ORDER BY t) FROM (SELECT table_name || ':' || privilege_type AS t
              FROM information_schema.role_table_grants WHERE grantee = 'eventos_analytics_ro') g) AS tables,
           (SELECT count(*)::int FROM information_schema.column_privileges
             WHERE grantee = 'eventos_analytics_ro') AS columns,
           (SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace = 'eventos'::regnamespace
               AND has_function_privilege('eventos_analytics_ro', p.oid, 'EXECUTE')) AS functions`,
      )
    ).rows[0];

  it('removes only its objects, keeps every report, and re-applies cleanly', async () => {
    // Measured once newer migrations (which also change view grants, e.g. 017) are rolled back.
    await rollbackNewerThan(db, M1);
    const withM1 = await privileges();
    const before = await db('analytics_reports').orderBy('id');
    expect(before.length).toBeGreaterThan(0);

    const [, applied] = await db.migrate.down();
    expect(applied).toEqual([M1]);
    const triggers = await db.raw(
      `SELECT count(*)::int AS n FROM pg_trigger
        WHERE tgrelid = 'eventos.analytics_reports'::regclass AND NOT tgisinternal`,
    );
    expect(triggers.rows[0].n).toBe(0);
    const leftovers = await db.raw(
      `SELECT (SELECT count(*) FROM pg_proc WHERE proname = 'analytics_reports_guard_insert')::int AS fn,
              (SELECT count(*) FROM pg_indexes WHERE indexname IN
                 ('analytics_reports_one_post_event_key', 'analytics_reports_pre_event_fingerprint_key'))::int AS idx,
              (SELECT count(*) FROM pg_constraint
                WHERE conname = 'analytics_reports_pre_event_fingerprint')::int AS chk,
              (SELECT count(*) FROM pg_proc WHERE proname IN ('forbid_update', 'forbid_delete', 'forbid_truncate'))::int AS shared`,
    );
    expect(leftovers.rows[0]).toEqual({ fn: 0, idx: 0, chk: 0, shared: 3 });
    expect(await db('analytics_reports').orderBy('id')).toEqual(before);
    expect(await privileges()).toEqual(withM1);

    await db.migrate.up(); // 011
    expect(await db('analytics_reports').orderBy('id')).toEqual(before);
    expect(await privileges()).toEqual(withM1);
    await db.migrate.latest();
    expect((await db.migrate.list())[0]).toHaveLength(await migrationCount(db));
    expect(await db('analytics_reports').orderBy('id')).toEqual(before);
  });
});
