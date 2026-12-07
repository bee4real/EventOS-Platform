// In-memory throttling of failed credential checks (D6, OPEN-18). Within a 15-minute window:
//   - at most 5 failures per email+IP and 50 per IP (D6);
//   - at most 20 failures per EMAIL, whatever the IP (OPEN-18, approved 2026-11-15). The client
//     IP is only as trustworthy as the proxy chain: a caller reaching the backend's public host
//     directly can forge X-Forwarded-For and rotate its apparent IP, which the per-IP and
//     email+IP counters cannot stop. This counter caps the guesses against one account anyway.
//     Trade-off: someone who knows an address can keep that account temporarily locked by
//     spending its allowance; the user waits out the window (same generic 429, no detail).
// Used by login, gate-staff setup, account recovery and password change.
//
// LIMITATION (documented in DECISIONS.md): counters live in this process's memory. They
// reset on restart and are not shared between instances, so the limits hold only while the
// API runs as a single instance (the planned Render deployment). Running more than one
// instance needs a shared store (e.g. a database table) instead.
import { createHash } from 'node:crypto';

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_ACCOUNT_IP = 5;
export const MAX_FAILURES_PER_IP = 50;
export const MAX_FAILURES_PER_EMAIL = 20;
// Upper bound on tracked keys per map, so a flood of distinct emails cannot exhaust memory.
const MAX_ENTRIES = 10_000;

// Emails are hashed before being used as keys, so the process holds no plaintext addresses.
const digest = (value) => createHash('sha256').update(value).digest('base64url');

export function createLoginRateLimiter({
  now = () => new Date(),
  windowMs = LOGIN_WINDOW_MS,
  maxPerAccountIp = MAX_FAILURES_PER_ACCOUNT_IP,
  maxPerIp = MAX_FAILURES_PER_IP,
  maxPerEmail = MAX_FAILURES_PER_EMAIL,
  maxEntries = MAX_ENTRIES,
} = {}) {
  const accountIp = new Map();
  const ips = new Map();
  const emails = new Map();
  const accountKey = (ip, email) => digest(`${ip}\n${email}`);
  const ipKey = (ip) => digest(String(ip));
  // A distinct prefix keeps per-email keys apart from email+IP keys.
  const emailKey = (email) => digest(`email\n${email}`);

  const live = (map, key, at) => {
    const entry = map.get(key);
    if (!entry) return null;
    if (entry.resetAt <= at) {
      map.delete(key);
      return null;
    }
    return entry;
  };

  const prune = (map, at) => {
    if (map.size <= maxEntries) return;
    for (const [key, entry] of map) if (entry.resetAt <= at) map.delete(key);
    // Still too many: drop the least recently updated entries (Map keeps insertion order).
    while (map.size > maxEntries) map.delete(map.keys().next().value);
  };

  const bump = (map, key, at) => {
    const entry = live(map, key, at) ?? { count: 0, resetAt: at + windowMs };
    entry.count += 1;
    map.delete(key);
    map.set(key, entry);
    prune(map, at);
  };

  return Object.freeze({
    // Seconds until another attempt is allowed, or 0 if it is allowed now.
    retryAfterSeconds(ip, email) {
      const at = now().getTime();
      const waits = [];
      const pair = live(accountIp, accountKey(ip, email), at);
      if (pair && pair.count >= maxPerAccountIp) waits.push(pair.resetAt - at);
      const perIp = live(ips, ipKey(ip), at);
      if (perIp && perIp.count >= maxPerIp) waits.push(perIp.resetAt - at);
      const perEmail = live(emails, emailKey(email), at);
      if (perEmail && perEmail.count >= maxPerEmail) waits.push(perEmail.resetAt - at);
      return waits.length ? Math.ceil(Math.max(...waits) / 1000) : 0;
    },
    recordFailure(ip, email) {
      const at = now().getTime();
      bump(accountIp, accountKey(ip, email), at);
      bump(ips, ipKey(ip), at);
      bump(emails, emailKey(email), at);
    },
    // A successful check proves knowledge of the secret: it clears that email+IP counter and
    // the per-email counter. The per-IP counter keeps running.
    recordSuccess(ip, email) {
      accountIp.delete(accountKey(ip, email));
      emails.delete(emailKey(email));
    },
    get size() {
      return { accountIp: accountIp.size, ips: ips.size, emails: emails.size };
    },
  });
}
