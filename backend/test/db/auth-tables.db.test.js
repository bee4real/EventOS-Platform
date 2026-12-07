// Database rules for migration 007: sessions and one-time gate-staff setup codes.
// All data is synthetic and lives only in the test database.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, expectDbError } from './fixtures.js';
import { createTestDb } from './test-db.js';

const FK = '23503';
const UNIQUE = '23505';
const CHECK = '23514';
const RESTRICT = '23001';

const hash32 = () => createHash('sha256').update(randomBytes(32)).digest();

let db;
let organiser;
let attendee;

beforeAll(async () => {
  db = createTestDb();
  organiser = await createUser(db, 'organiser');
  attendee = await createUser(db, 'attendee');
});
afterAll(() => db.destroy());

async function insertSession(values = {}) {
  const [row] = await db('sessions')
    .insert({
      token_hash: hash32(),
      user_id: attendee,
      expires_at: db.raw("now() + interval '12 hours'"),
      ...values,
    })
    .returning('*');
  return row;
}

async function insertCode(userId, values = {}) {
  const [row] = await db('account_setup_codes')
    .insert({
      user_id: userId,
      created_by: organiser,
      code_hash: hash32(),
      expires_at: db.raw("now() + interval '72 hours'"),
      ...values,
    })
    .returning('*');
  return row;
}

const indexNames = async (table) =>
  (
    await db.raw(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'eventos' AND tablename = ? ORDER BY 1`,
      [table],
    )
  ).rows.map((r) => r.indexname);

const triggerNames = async (table) =>
  (
    await db.raw(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = ?::regclass AND NOT tgisinternal ORDER BY 1`,
      [`eventos.${table}`],
    )
  ).rows.map((r) => r.tgname);

describe('sessions table (SEC-01, D1, D5)', () => {
  it('has the expected indexes and triggers', async () => {
    expect(await indexNames('sessions')).toEqual([
      'sessions_expires_idx',
      'sessions_pkey',
      'sessions_user_idx',
    ]);
    expect(await triggerNames('sessions')).toEqual(['sessions_guard_update']);
  });

  it('stores a 32-byte token hash for an existing user', async () => {
    const row = await insertSession();
    expect(row.token_hash).toHaveLength(32);
    await expectDbError(insertSession({ token_hash: randomBytes(16) }), CHECK);
    await expectDbError(insertSession({ token_hash: Buffer.from('plain-token') }), CHECK);
    await expectDbError(
      insertSession({ user_id: '00000000-0000-4000-8000-000000000000' }),
      FK,
      'sessions_user_id_fkey',
    );
  });

  it('rejects a duplicate token hash', async () => {
    const row = await insertSession();
    await expectDbError(insertSession({ token_hash: row.token_hash }), UNIQUE, 'sessions_pkey');
  });

  it('enforces the 12-hour absolute limit', async () => {
    await expectDbError(
      insertSession({ expires_at: db.raw("now() + interval '12 hours 1 second'") }),
      CHECK,
      'sessions_absolute_limit',
    );
    await expectDbError(
      insertSession({ expires_at: db.raw('now()') }),
      CHECK,
      'sessions_absolute_limit',
    );
  });

  it('keeps last_seen_at within the session lifetime', async () => {
    await expectDbError(
      insertSession({ last_seen_at: db.raw("now() - interval '1 second'") }),
      CHECK,
      'sessions_seen_within_lifetime',
    );
    const row = await insertSession();
    await expectDbError(
      db('sessions')
        .where({ token_hash: row.token_hash })
        .update({ last_seen_at: db.raw("now() + interval '13 hours'") }),
      CHECK,
      'sessions_seen_within_lifetime',
    );
  });

  it('allows only last_seen_at to change', async () => {
    const row = await insertSession();
    await db('sessions')
      .where({ token_hash: row.token_hash })
      .update({ last_seen_at: db.raw("now() + interval '1 minute'") });
    for (const change of [
      { expires_at: db.raw("now() + interval '1 hour'") },
      { user_id: organiser },
      { token_hash: hash32() },
      { created_at: db.raw("now() - interval '1 minute'") },
    ]) {
      await expectDbError(
        db('sessions').where({ token_hash: row.token_hash }).update(change),
        CHECK,
        "Only a session's last_seen_at can change",
      );
    }
  });

  it('can be deleted (logout, revocation, expiry clean-up)', async () => {
    const row = await insertSession();
    expect(await db('sessions').where({ token_hash: row.token_hash }).del()).toBe(1);
  });
});

describe('account_setup_codes table (D4, A1)', () => {
  it('has the expected indexes and triggers', async () => {
    expect(await indexNames('account_setup_codes')).toEqual([
      'account_setup_codes_code_hash_key',
      'account_setup_codes_created_by_idx',
      'account_setup_codes_one_active_key',
      'account_setup_codes_one_used_key',
      'account_setup_codes_pkey',
    ]);
    expect(await triggerNames('account_setup_codes')).toEqual([
      'account_setup_codes_forbid_delete',
      'account_setup_codes_forbid_truncate',
      'account_setup_codes_guard',
    ]);
  });

  it('only issues codes to gate staff, and only from organisers', async () => {
    const staff = await createUser(db, 'gate_staff');
    await expectDbError(insertCode(attendee), FK, 'account_setup_codes_user_fk');
    await expectDbError(insertCode(organiser), FK, 'account_setup_codes_user_fk');
    await expectDbError(
      insertCode(staff, { created_by: attendee }),
      FK,
      'account_setup_codes_creator_fk',
    );
    const row = await insertCode(staff);
    expect(row.user_role).toBe('gate_staff');
    expect(row.creator_role).toBe('organiser');
  });

  it('stores only a 32-byte hash, unique across all codes', async () => {
    const staff = await createUser(db, 'gate_staff');
    const other = await createUser(db, 'gate_staff');
    await expectDbError(insertCode(staff, { code_hash: Buffer.from('ABCD-EFGH') }), CHECK);
    const row = await insertCode(staff);
    await expectDbError(
      insertCode(other, { code_hash: row.code_hash }),
      UNIQUE,
      'account_setup_codes_code_hash_key',
    );
  });

  it('is valid for at most 72 hours', async () => {
    const staff = await createUser(db, 'gate_staff');
    await expectDbError(
      insertCode(staff, { expires_at: db.raw("now() + interval '72 hours 1 second'") }),
      CHECK,
      'account_setup_codes_lifetime',
    );
    await expectDbError(
      insertCode(staff, { expires_at: db.raw('now()') }),
      CHECK,
      'account_setup_codes_lifetime',
    );
  });

  it('allows one outstanding code per account; issuing a new one requires revoking the old', async () => {
    const staff = await createUser(db, 'gate_staff');
    const first = await insertCode(staff);
    await expectDbError(insertCode(staff), UNIQUE, 'account_setup_codes_one_active_key');
    await db('account_setup_codes')
      .where({ id: first.id })
      .update({ revoked_at: db.raw('now()') });
    const second = await insertCode(staff);
    expect(second.id).not.toBe(first.id);
  });

  it('cannot be created already used or revoked', async () => {
    const staff = await createUser(db, 'gate_staff');
    await expectDbError(
      insertCode(staff, { used_at: db.raw('now()') }),
      CHECK,
      'cannot already be used or revoked',
    );
    await expectDbError(
      insertCode(staff, { revoked_at: db.raw('now()') }),
      CHECK,
      'cannot already be used or revoked',
    );
  });

  it('is used at most once, never after expiry, and never both used and revoked', async () => {
    const staff = await createUser(db, 'gate_staff');
    const code = await insertCode(staff);
    const where = db('account_setup_codes').where({ id: code.id });

    await expectDbError(
      where.clone().update({ used_at: db.raw("now() + interval '73 hours'") }),
      CHECK,
      'account_setup_codes_used_in_time',
    );
    await expectDbError(
      where.clone().update({ used_at: db.raw('now()'), revoked_at: db.raw('now()') }),
      CHECK,
      'account_setup_codes_used_or_revoked',
    );

    await where.clone().update({ used_at: db.raw('now()') });
    await expectDbError(
      where.clone().update({ used_at: db.raw("now() + interval '1 second'") }),
      CHECK,
      'can be used or revoked only once',
    );
    await expectDbError(
      where.clone().update({ revoked_at: db.raw('now()') }),
      CHECK,
      'can be used or revoked only once',
    );
  });

  it('lets an account be set up only once', async () => {
    const staff = await createUser(db, 'gate_staff');
    const code = await insertCode(staff);
    await db('account_setup_codes')
      .where({ id: code.id })
      .update({ used_at: db.raw('now()') });
    await expectDbError(insertCode(staff), CHECK, 'already been set up');
  });

  it('cannot have its identity, hash or expiry changed', async () => {
    const staff = await createUser(db, 'gate_staff');
    const code = await insertCode(staff);
    for (const change of [
      { code_hash: hash32() },
      { expires_at: db.raw("now() + interval '1 hour'") },
      { created_by: await createUser(db, 'organiser') },
      { user_id: await createUser(db, 'gate_staff') },
    ]) {
      await expectDbError(
        db('account_setup_codes').where({ id: code.id }).update(change),
        CHECK,
        'cannot be changed, only used or revoked',
      );
    }
  });

  it('is never deleted or truncated (audit trail)', async () => {
    const staff = await createUser(db, 'gate_staff');
    const code = await insertCode(staff);
    await expectDbError(db('account_setup_codes').where({ id: code.id }).del(), RESTRICT);
    await expectDbError(db.raw('TRUNCATE account_setup_codes'), RESTRICT);
  });

  it('lets exactly one of two concurrent attempts use the same code', async () => {
    const staff = await createUser(db, 'gate_staff');
    const code = await insertCode(staff);
    // The single-statement conditional update the setup service will use.
    const consume = () =>
      db.raw(
        `UPDATE account_setup_codes SET used_at = now()
          WHERE code_hash = ? AND user_id = ? AND used_at IS NULL AND revoked_at IS NULL
            AND expires_at > now()
        RETURNING id`,
        [code.code_hash, staff],
      );
    const results = await Promise.all([consume(), consume(), consume()]);
    expect(results.map((r) => r.rows.length).sort()).toEqual([0, 0, 1]);
  });
});
