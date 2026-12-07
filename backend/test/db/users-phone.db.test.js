// users.phone CHECK constraint after migration 008 (intended rule: optional leading "+",
// then 9–15 digits). Synthetic data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectDbError } from './fixtures.js';
import { createTestDb } from './test-db.js';

const CHECK = '23514';

let db;
beforeAll(() => {
  db = createTestDb();
});
afterAll(() => db.destroy());

const insertWithPhone = (phone) =>
  db('users')
    .insert({
      email: `phone.${randomUUID()}@example.test`,
      full_name: 'Phone Test',
      password_hash: 'not-a-real-hash',
      role: 'attendee',
      phone,
    })
    .returning('phone');

describe('users.phone constraint (migration 008)', () => {
  it('is stored with the intended pattern and validated', async () => {
    const { rows } = await db.raw(
      `SELECT pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
        WHERE conname = 'users_phone_check' AND conrelid = 'eventos.users'::regclass`,
    );
    expect(rows).toEqual([
      { def: String.raw`CHECK ((phone ~ '^\+?[0-9]{9,15}$'::text))`, convalidated: true },
    ]);
  });

  it.each([
    ['+254700000001', 'international format'],
    ['254700000001', 'country code without +'],
    ['0700000001', 'local format'],
    ['123456789', 'minimum 9 digits'],
    ['+123456789012345', 'maximum 15 digits with +'],
    [null, 'no phone (optional)'],
  ])('accepts %s (%s)', async (phone) => {
    const [row] = await insertWithPhone(phone);
    expect(row.phone).toBe(phone);
  });

  it.each([
    ['12345678', '8 digits'],
    ['1234567890123456', '16 digits'],
    ['+', 'plus only'],
    ['', 'empty string'],
    ['++254700000001', 'two pluses'],
    ['254700000001+', 'trailing plus'],
    ['254 700 000 001', 'spaces'],
    ['0700-000-001', 'dashes'],
    [' +254700000001', 'leading space'],
    ['+25470000000a', 'letter'],
    ['+254700000001\n', 'trailing newline'],
  ])('rejects %j (%s)', async (phone) => {
    await expectDbError(insertWithPhone(phone), CHECK, 'users_phone_check');
  });
});
