// Stage 11 unit tests: scan input validation, token hashing (safeguard 4) and which database
// errors count as a lost check-in race (safeguard 2: nothing else is mapped).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isLostRace, isRevokedDuringScan, SCAN_RESULTS, tokenHash } from './check-in.service.js';
import { scanSchema } from './gate.routes.js';

describe('scan request schema', () => {
  it('trims the entrance label and keeps the token as sent', () => {
    expect(scanSchema.parse({ token: ' abc ', entranceLabel: '  North gate ' })).toEqual({
      token: ' abc ',
      entranceLabel: 'North gate',
    });
  });

  it.each([
    [{ token: '', entranceLabel: 'Main' }],
    [{ token: 'x'.repeat(513), entranceLabel: 'Main' }],
    [{ token: 'abc', entranceLabel: '   ' }],
    [{ token: 'abc', entranceLabel: 'x'.repeat(61) }],
    [{ token: 'abc' }],
    [{ token: 'abc', entranceLabel: 'Main', eventId: 'other' }],
    [{ token: 42, entranceLabel: 'Main' }],
  ])('rejects %j', (body) => {
    expect(scanSchema.safeParse(body).success).toBe(false);
  });
});

describe('tokenHash', () => {
  it('is the SHA-256 hex digest and never contains the token', () => {
    const token = 'tok_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const hash = tokenHash(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hash).not.toContain(token);
  });
});

describe('check-in error mapping (ST-03)', () => {
  it('lists the seven recorded outcomes (FB-12 adds ticket_replaced)', () => {
    expect(SCAN_RESULTS).toHaveLength(7);
  });

  it('treats only the check-in uniqueness and checked-in trigger errors as a lost race', () => {
    expect(isLostRace({ code: '23505', constraint: 'check_ins_ticket_id_key' })).toBe(true);
    expect(
      isLostRace({ code: '23514', message: 'Ticket is checked_in and cannot be checked in' }),
    ).toBe(true);
  });

  it.each([
    [{ code: '23505', constraint: 'tickets_qr_token_key' }],
    [{ code: '23505' }],
    [{ code: '23514', message: 'Ticket is cancelled and cannot be checked in' }],
    [{ code: '23514', message: 'Check-in is not open for this event' }],
    [{ code: '40P01', message: 'deadlock detected' }],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }],
    [new Error('connection terminated')],
    [null],
  ])('does not mask %j', (error) => {
    expect(isLostRace(error)).toBe(false);
  });

  it('recognises a revocation during the scan only from its trigger message', () => {
    expect(
      isRevokedDuringScan({
        code: '23514',
        message: 'The scanner is not actively assigned to this event',
      }),
    ).toBe(true);
    expect(isRevokedDuringScan({ code: '23505', constraint: 'check_ins_ticket_id_key' })).toBe(
      false,
    );
  });
});
