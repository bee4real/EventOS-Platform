import { describe, expect, it } from 'vitest';
import { api, ApiError } from './api.js';
import { dateBlock, formatTime, fromNairobiInput, toNairobiInput } from './datetime.js';
import { matchPath, safeNextPath } from './router.js';
import { mockBackend } from '@/test/render.jsx';

describe('api utility (ARC-11, SEC-03)', () => {
  it('fetches a CSRF token before the first change and sends it', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'token-1' }],
      'POST /things': () => [201, { ok: true }],
    });
    expect(await api('/things', { method: 'POST', body: { a: 1 } })).toEqual({ ok: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /auth/session',
      'POST /things',
    ]);
    expect(calls[1].headers['X-CSRF-Token']).toBe('token-1');
    expect(calls[1].headers['Content-Type']).toBe('application/json');
  });

  it('refreshes a stale token once and retries', async () => {
    let session = 0;
    let attempts = 0;
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: `token-${++session}` }],
      'POST /things': () =>
        ++attempts === 1 ? [403, { error: 'csrf_invalid' }] : [200, { ok: 1 }],
    });
    await api('/things', { method: 'POST', body: {} });
    expect(calls.filter((c) => c.path === '/things').map((c) => c.headers['X-CSRF-Token'])).toEqual(
      ['token-1', 'token-2'],
    );
  });

  it('keeps the newest token from responses (e.g. after login)', async () => {
    const { calls } = mockBackend({
      'GET /auth/session': () => [200, { user: null, csrfToken: 'pre-auth' }],
      'POST /auth/login': () => [200, { user: {}, csrfToken: 'session-bound' }],
      'POST /things': () => [200, {}],
    });
    await api('/auth/login', { method: 'POST', body: {} });
    await api('/things', { method: 'POST', body: {} });
    expect(calls.at(-1).headers['X-CSRF-Token']).toBe('session-bound');
  });

  it('turns error responses into ApiError with code and issues', async () => {
    mockBackend({
      'GET /things': () => [400, { error: 'validation_failed', issues: [{ path: 'title' }] }],
    });
    const error = await api('/things').catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'validation_failed',
      issues: [{ path: 'title' }],
    });
  });
});

describe('Nairobi date handling (DB-09)', () => {
  it('converts between UTC and Nairobi form values', () => {
    expect(toNairobiInput('2030-03-14T15:00:00.000Z')).toBe('2030-03-14T18:00');
    expect(fromNairobiInput('2030-03-14T18:00')).toBe('2030-03-14T18:00:00+03:00');
    expect(toNairobiInput(null)).toBe('');
  });

  it('formats in Nairobi time regardless of the device timezone', () => {
    expect(formatTime('2030-03-14T21:30:00.000Z')).toBe('00:30');
    expect(dateBlock('2030-03-14T21:30:00.000Z')).toEqual({
      day: '15',
      month: 'Mar',
      weekday: 'Fri',
    });
  });
});

describe('safeNextPath (no open redirects)', () => {
  it.each([
    ['?next=%2Fevents%2Fabc', '/events/abc'],
    ['?next=%2Ftickets', '/tickets'],
    ['', null],
    ['?next=https%3A%2F%2Fevil.example', null],
    ['?next=%2F%2Fevil.example', null],
    ['?next=%2F%5Cevil.example', null],
    ['?next=javascript%3Aalert(1)', null],
  ])('%s -> %s', (search, expected) => {
    expect(safeNextPath(search)).toBe(expected);
  });
});

describe('matchPath', () => {
  it('extracts parameters and rejects other paths', () => {
    expect(matchPath('/organiser/events/:eventId', '/organiser/events/abc')).toEqual({
      eventId: 'abc',
    });
    expect(matchPath('/organiser/events/:eventId', '/organiser/events/abc/edit')).toBeNull();
    expect(matchPath('/organiser/events', '/organiser/events/')).toEqual({});
  });
});
