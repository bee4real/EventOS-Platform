// Stage 14 phase 2: migration 012 (account_recovery_codes) — database rules, SQLSTATEs,
// permissions, database-clock timestamps and reversibility. TEST database only; synthetic data.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEvent, createUser, expectDbError } from './fixtures.js';
import { createTestDb, migrationCount, rollbackNewerThan } from './test-db.js';

const CHECK = '23514';
const UNIQUE = '23505';
const RESTRICT = '23001';
const M012 = '20261114000012_account_recovery_codes.js';

let db;
beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

const hash = () => randomBytes(32);

// A gate-staff account created (first setup code) by `organiserId`; `setUp` uses that code.
async function staffCreatedBy(organiserId, { setUp = true } = {}) {
  const staffId = await createUser(db, 'gate_staff');
  const [code] = await db('account_setup_codes')
    .insert({
      user_id: staffId,
      created_by: organiserId,
      code_hash: hash(),
      expires_at: db.raw("now() + interval '72 hours'"),
    })
    .returning('id');
  if (setUp) {
    await db('account_setup_codes')
      .where({ id: code.id })
      .update({ used_at: db.raw('now()') });
  }
  return staffId;
}

async function assign(staffId, organiserId) {
  const eventId = await createEvent(db, organiserId);
  const [row] = await db('event_staff')
    .insert({ event_id: eventId, staff_user_id: staffId, assigned_by: organiserId })
    .returning('id');
  return row.id;
}

const operatorCode = (userId, role, extra = {}) => ({
  user_id: userId,
  user_role: role,
  issued_by_kind: 'operator',
  operator_label: 'Synthetic operator',
  code_hash: hash(),
  expires_at: db.raw("now() + interval '1 hour'"), // replaced by the trigger
  ...extra,
});

const organiserCode = (staffId, organiserId, extra = {}) => ({
  user_id: staffId,
  user_role: 'gate_staff',
  issued_by_kind: 'organiser',
  issued_by: organiserId,
  issuer_role: 'organiser',
  code_hash: hash(),
  expires_at: db.raw("now() + interval '1 hour'"),
  ...extra,
});

const insert = (row) => db('account_recovery_codes').insert(row).returning('*');

describe('migration 012 objects and permissions', () => {
  it('is an authentication table: owner-only ACL, no access for PUBLIC or the analytics role', async () => {
    const { rows } = await db.raw(
      `SELECT (SELECT relacl::text FROM pg_class WHERE oid = 'eventos.account_recovery_codes'::regclass) AS acl,
              has_table_privilege('eventos_analytics_ro', 'eventos.account_recovery_codes',
                'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS analytics,
              has_function_privilege('eventos_analytics_ro', 'eventos.account_recovery_codes_guard()', 'EXECUTE') AS exec,
              (SELECT proacl::text FROM pg_proc WHERE proname = 'account_recovery_codes_guard') AS fn_acl`,
    );
    expect(rows[0]).toEqual({
      acl: '{eventos_app=arwdDxtm/eventos_app}',
      analytics: false,
      exec: false,
      fn_acl: '{eventos_app=X/eventos_app}',
    });
  });

  it('has exactly its triggers and indexes', async () => {
    const triggers = await db.raw(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'eventos.account_recovery_codes'::regclass
          AND NOT tgisinternal ORDER BY 1`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual([
      'account_recovery_codes_forbid_delete',
      'account_recovery_codes_forbid_truncate',
      'account_recovery_codes_guard',
    ]);
    const indexes = await db.raw(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'account_recovery_codes' ORDER BY 1`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      'account_recovery_codes_code_hash_key',
      'account_recovery_codes_issued_by_idx',
      'account_recovery_codes_one_active_key',
      'account_recovery_codes_pkey',
    ]);
  });
});

describe('database-clock timestamps (R2)', () => {
  it('overwrites supplied times and sets exactly 1 hour (operator) or 24 hours (organiser)', async () => {
    const attendee = await createUser(db, 'attendee');
    const [op] = await insert(
      operatorCode(attendee, 'attendee', {
        created_at: '2000-01-01T00:00:00Z',
        expires_at: '2099-01-01T00:00:00Z',
      }),
    );
    expect(Math.abs(Date.now() - op.created_at.getTime())).toBeLessThan(60_000);
    expect(op.expires_at.getTime() - op.created_at.getTime()).toBe(60 * 60 * 1000);

    const organiser = await createUser(db, 'organiser');
    const staff = await staffCreatedBy(organiser);
    await assign(staff, organiser);
    const [org] = await insert(organiserCode(staff, organiser));
    expect(org.expires_at.getTime() - org.created_at.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('stamps used_at and revoked_at with database time, never a supplied value', async () => {
    const attendee = await createUser(db, 'attendee');
    const [code] = await insert(operatorCode(attendee, 'attendee'));
    const [used] = await db('account_recovery_codes')
      .where({ id: code.id })
      .update({ used_at: '2099-01-01T00:00:00Z' })
      .returning('used_at');
    expect(Math.abs(Date.now() - used.used_at.getTime())).toBeLessThan(60_000);

    const other = await createUser(db, 'attendee');
    const [second] = await insert(operatorCode(other, 'attendee'));
    const [revoked] = await db('account_recovery_codes')
      .where({ id: second.id })
      .update({ revoked_at: '1999-01-01T00:00:00Z' })
      .returning('revoked_at');
    expect(revoked.revoked_at.getTime()).toBeGreaterThanOrEqual(second.created_at.getTime());
  });
});

describe('business-rule refusals have their own SQLSTATEs', () => {
  it('RC001: inactive or missing accounts', async () => {
    const attendee = await createUser(db, 'attendee');
    await db('users').where({ id: attendee }).update({ is_active: false });
    await expectDbError(insert(operatorCode(attendee, 'attendee')), 'RC001');
  });

  it('RC002: gate staff who have not finished setup', async () => {
    const organiser = await createUser(db, 'organiser');
    const staff = await staffCreatedBy(organiser, { setUp: false });
    await expectDbError(insert(operatorCode(staff, 'gate_staff')), 'RC002');
  });

  it('RC003: an organiser who did not create the account (R1)', async () => {
    const creator = await createUser(db, 'organiser');
    const other = await createUser(db, 'organiser');
    const staff = await staffCreatedBy(creator);
    await assign(staff, other);
    await expectDbError(insert(organiserCode(staff, other)), 'RC003');
  });

  it('RC004: assignments not exclusive to the organiser, or none at all (R1)', async () => {
    const creator = await createUser(db, 'organiser');
    const staff = await staffCreatedBy(creator);
    await expectDbError(insert(organiserCode(staff, creator)), 'RC004'); // no assignment yet
    await assign(staff, creator);
    const other = await createUser(db, 'organiser');
    await assign(staff, other); // also works for someone else
    await expectDbError(insert(organiserCode(staff, creator)), 'RC004');
  });

  it('RC005: a direct attempt to use an expired code (defensive safeguard)', async () => {
    const attendee = await createUser(db, 'attendee');
    // Fixture: an already-expired code. The guard trigger (which would set fresh times) is
    // disabled only inside this transaction; CHECK constraints stay enforced. ALTER TABLE is
    // transactional, so the trigger is enabled again on commit — or on rollback if anything
    // fails.
    const [expired] = await db.transaction(async (trx) => {
      await trx.raw(
        'ALTER TABLE account_recovery_codes DISABLE TRIGGER account_recovery_codes_guard',
      );
      const rows = await trx('account_recovery_codes')
        .insert({
          ...operatorCode(attendee, 'attendee'),
          // now() is one instant per transaction, so the lifetime is exactly 1 hour (the
          // lifetime CHECK stays enforced while only the guard trigger is disabled).
          created_at: trx.raw("now() - interval '2 hours'"),
          expires_at: trx.raw("now() - interval '1 hour'"),
        })
        .returning('id');
      await trx.raw(
        'ALTER TABLE account_recovery_codes ENABLE TRIGGER account_recovery_codes_guard',
      );
      return rows;
    });
    const { rows } = await db.raw(
      `SELECT tgenabled FROM pg_trigger WHERE tgname = 'account_recovery_codes_guard'`,
    );
    expect(rows[0].tgenabled).toBe('O'); // enabled again before the attempt

    await expectDbError(
      db('account_recovery_codes')
        .where({ id: expired.id })
        .update({ used_at: db.raw('now()') }),
      'RC005',
    );
  });
});

describe('integrity rules', () => {
  it('allows one outstanding code per account, and a new one after revoking', async () => {
    const attendee = await createUser(db, 'attendee');
    const [first] = await insert(operatorCode(attendee, 'attendee'));
    await expectDbError(insert(operatorCode(attendee, 'attendee')), UNIQUE, 'one_active_key');
    await db('account_recovery_codes')
      .where({ id: first.id })
      .update({ revoked_at: db.raw('now()') });
    await insert(operatorCode(attendee, 'attendee'));
  });

  it('keeps misuse as 23514: pre-used inserts, changed columns, second use or revoke', async () => {
    const attendee = await createUser(db, 'attendee');
    await expectDbError(
      insert(operatorCode(attendee, 'attendee', { used_at: db.raw('now()') })),
      CHECK,
    );
    const [code] = await insert(operatorCode(attendee, 'attendee'));
    await expectDbError(
      db('account_recovery_codes').where({ id: code.id }).update({ code_hash: hash() }),
      CHECK,
      'only used or revoked',
    );
    await db('account_recovery_codes')
      .where({ id: code.id })
      .update({ used_at: db.raw('now()') });
    for (const change of [{ used_at: db.raw('now()') }, { revoked_at: db.raw('now()') }]) {
      await expectDbError(
        db('account_recovery_codes').where({ id: code.id }).update(change),
        CHECK,
      );
    }
  });

  it('checks issuer details: operators need a label; organisers only for gate staff', async () => {
    const attendee = await createUser(db, 'attendee');
    await expectDbError(
      insert(operatorCode(attendee, 'attendee', { operator_label: null })),
      CHECK,
    );
    const organiser = await createUser(db, 'organiser');
    // An operator code must not name an organiser issuer (passes the trigger, fails the CHECK).
    await expectDbError(
      insert(
        operatorCode(attendee, 'attendee', { issued_by: organiser, issuer_role: 'organiser' }),
      ),
      CHECK,
      'account_recovery_codes_issuer',
    );
    // Organiser codes for non-staff are refused by the trigger's R1 check before any CHECK.
    await expectDbError(
      insert({ ...organiserCode(attendee, organiser), user_role: 'attendee' }),
      'RC003',
    );
  });

  it('cannot be deleted or truncated', async () => {
    const attendee = await createUser(db, 'attendee');
    const [code] = await insert(operatorCode(attendee, 'attendee'));
    await expectDbError(db('account_recovery_codes').where({ id: code.id }).del(), RESTRICT);
    await expectDbError(db.raw('TRUNCATE account_recovery_codes'), RESTRICT);
  });
});

describe('rollback of migration 012', () => {
  it('removes only its table and function, and re-applies cleanly', async () => {
    await rollbackNewerThan(db, M012);
    const [, applied] = await db.migrate.down();
    expect(applied).toEqual([M012]);
    const { rows } = await db.raw(
      `SELECT to_regclass('eventos.account_recovery_codes') AS tbl,
              (SELECT count(*) FROM pg_proc WHERE proname = 'account_recovery_codes_guard')::int AS fn,
              (SELECT count(*) FROM pg_proc WHERE proname IN ('forbid_delete', 'forbid_truncate'))::int AS shared,
              to_regclass('eventos.account_setup_codes') AS setup`,
    );
    expect(rows[0]).toEqual({ tbl: null, fn: 0, shared: 2, setup: 'account_setup_codes' });
    await db.migrate.latest();
    expect((await db.migrate.list())[0]).toHaveLength(await migrationCount(db));
  });
});
