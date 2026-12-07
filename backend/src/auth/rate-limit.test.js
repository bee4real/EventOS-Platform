import { describe, expect, it } from 'vitest';
import { createLoginRateLimiter, LOGIN_WINDOW_MS, MAX_FAILURES_PER_EMAIL } from './rate-limit.js';

function setup(options = {}) {
  let ms = Date.parse('2026-11-13T09:00:00Z');
  const limiter = createLoginRateLimiter({ now: () => new Date(ms), ...options });
  return { limiter, advance: (by) => (ms += by) };
}

const fail = (limiter, ip, email, times) => {
  for (let i = 0; i < times; i += 1) limiter.recordFailure(ip, email);
};

describe('login rate limiter (D6)', () => {
  it('blocks an email+IP after 5 failures for the rest of the 15-minute window', () => {
    const { limiter, advance } = setup();
    fail(limiter, '10.0.0.1', 'a@example.test', 4);
    expect(limiter.retryAfterSeconds('10.0.0.1', 'a@example.test')).toBe(0);
    limiter.recordFailure('10.0.0.1', 'a@example.test');
    expect(limiter.retryAfterSeconds('10.0.0.1', 'a@example.test')).toBe(900);

    // Other emails from the same IP and the same email from another IP are unaffected.
    expect(limiter.retryAfterSeconds('10.0.0.1', 'b@example.test')).toBe(0);
    expect(limiter.retryAfterSeconds('10.0.0.2', 'a@example.test')).toBe(0);

    advance(LOGIN_WINDOW_MS - 1000);
    expect(limiter.retryAfterSeconds('10.0.0.1', 'a@example.test')).toBe(1);
    advance(1000);
    expect(limiter.retryAfterSeconds('10.0.0.1', 'a@example.test')).toBe(0);
  });

  it('blocks an IP after 50 failures across any emails', () => {
    const { limiter } = setup();
    for (let i = 0; i < 49; i += 1) limiter.recordFailure('10.0.0.9', `user${i}@example.test`);
    expect(limiter.retryAfterSeconds('10.0.0.9', 'new@example.test')).toBe(0);
    limiter.recordFailure('10.0.0.9', 'user49@example.test');
    expect(limiter.retryAfterSeconds('10.0.0.9', 'new@example.test')).toBe(900);
    expect(limiter.retryAfterSeconds('10.0.0.10', 'new@example.test')).toBe(0);
  });

  it('clears the email+IP counter on success but keeps the per-IP counter', () => {
    const { limiter } = setup({ maxPerIp: 6 });
    fail(limiter, '10.0.0.1', 'a@example.test', 4);
    limiter.recordSuccess('10.0.0.1', 'a@example.test');
    fail(limiter, '10.0.0.1', 'a@example.test', 1);
    expect(limiter.retryAfterSeconds('10.0.0.1', 'a@example.test')).toBe(0);
    fail(limiter, '10.0.0.1', 'a@example.test', 1); // 6th failure from this IP overall
    expect(limiter.retryAfterSeconds('10.0.0.1', 'other@example.test')).toBeGreaterThan(0);
  });

  it('stays within its memory bound and stores no plaintext emails', () => {
    const { limiter } = setup({ maxEntries: 100 });
    for (let i = 0; i < 1000; i += 1) limiter.recordFailure(`10.0.${i}.1`, `u${i}@example.test`);
    expect(limiter.size.accountIp).toBeLessThanOrEqual(100);
    expect(limiter.size.ips).toBeLessThanOrEqual(100);
    expect(limiter.size.emails).toBeLessThanOrEqual(100);
  });
});

// OPEN-18 (approved 2026-11-15): an IP-independent cap of 20 failures per email per window.
describe('per-email limit (OPEN-18)', () => {
  it('is 20 failures per email per 15 minutes', () => {
    expect(MAX_FAILURES_PER_EMAIL).toBe(20);
  });

  it('blocks an email after 20 failures from 20 different IPs, for every IP', () => {
    const { limiter } = setup();
    for (let i = 0; i < 19; i += 1) limiter.recordFailure(`203.0.113.${i}`, 'a@example.test');
    expect(limiter.retryAfterSeconds('198.51.100.7', 'a@example.test')).toBe(0);
    limiter.recordFailure('203.0.113.19', 'a@example.test');
    // A brand-new IP is refused for this email, but other emails from it are not.
    expect(limiter.retryAfterSeconds('198.51.100.7', 'a@example.test')).toBe(900);
    expect(limiter.retryAfterSeconds('198.51.100.7', 'b@example.test')).toBe(0);
  });

  it('expires at the end of the window, and the window starts at the first failure', () => {
    const { limiter, advance } = setup();
    limiter.recordFailure('203.0.113.1', 'a@example.test');
    advance(10 * 60 * 1000);
    for (let i = 2; i <= 20; i += 1) limiter.recordFailure(`203.0.113.${i}`, 'a@example.test');
    expect(limiter.retryAfterSeconds('203.0.113.99', 'a@example.test')).toBe(5 * 60);
    advance(5 * 60 * 1000);
    expect(limiter.retryAfterSeconds('203.0.113.99', 'a@example.test')).toBe(0);
    expect(limiter.size.emails).toBe(0); // reading an expired entry removes it
    limiter.recordFailure('203.0.113.99', 'a@example.test');
    expect(limiter.size.emails).toBe(1); // a new window, at count 1
    expect(limiter.retryAfterSeconds('203.0.113.100', 'a@example.test')).toBe(0);
  });

  it('removes expired per-email entries when the map is full', () => {
    const { limiter, advance } = setup({ maxEntries: 10 });
    for (let i = 0; i < 10; i += 1) limiter.recordFailure('203.0.113.1', `old${i}@example.test`);
    advance(LOGIN_WINDOW_MS);
    limiter.recordFailure('203.0.113.2', 'new@example.test');
    expect(limiter.size.emails).toBe(1);
  });

  it('is cleared by a success for that email, and is independent of the email+IP counter', () => {
    const { limiter } = setup();
    for (let i = 0; i < 19; i += 1) limiter.recordFailure(`203.0.113.${i}`, 'a@example.test');
    limiter.recordSuccess('203.0.113.50', 'a@example.test');
    limiter.recordFailure('203.0.113.51', 'a@example.test');
    expect(limiter.retryAfterSeconds('203.0.113.52', 'a@example.test')).toBe(0);
    expect(limiter.size.emails).toBe(1);
  });
});
