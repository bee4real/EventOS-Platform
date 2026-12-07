// Stage 14 phase 4: guards the production hosting configuration (vercel.json) against drift
// from the app. Vercel serves the built index.html with this Content-Security-Policy, so an
// edit to the inline theme script without updating its hash would break the theme at
// first paint in production only. ARC-15: /api/* must stay a same-origin rewrite.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const vercel = JSON.parse(read('../../vercel.json'));
const html = read('../index.html');

const pageHeaders = vercel.headers.find((rule) => rule.source === '/((?!api/).*)').headers;
const header = (key) => pageHeaders.find((h) => h.key === key)?.value;
const csp = Object.fromEntries(
  header('Content-Security-Policy')
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .map(([name, ...values]) => [name, values]),
);

describe('vercel.json', () => {
  it('allows exactly the inline scripts in index.html, by hash', () => {
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
      ([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`,
    );
    expect(inline).toHaveLength(1);
    expect(csp['script-src']).toEqual(["'self'", ...inline]);
  });

  it('never allows unsafe-inline or unsafe-eval scripts, framing or plugins', () => {
    expect(csp['script-src']).not.toContain("'unsafe-inline'");
    expect(csp['script-src']).not.toContain("'unsafe-eval'");
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['connect-src']).toEqual(["'self'"]); // the API is same-origin (ARC-15)
  });

  it('keeps the camera for the gate scanner only on this origin', () => {
    expect(header('Permissions-Policy')).toMatch(/(^|, )camera=\(self\)(,|$)/);
  });

  it('rewrites /api/* to an https backend first, then falls back to the app', () => {
    const [api, spa] = vercel.rewrites;
    expect(api.source).toBe('/api/:path*');
    expect(api.destination).toMatch(/^https:\/\/[^/]+\/api\/:path\*$/);
    expect(spa).toEqual({ source: '/((?!assets/).*)', destination: '/index.html' });
  });

  // A missing hashed asset (e.g. an old tab after a redeploy) must be a 404, never index.html
  // served with the one-year immutable cache header that /assets/ responses carry.
  it('never answers /assets/ requests with the app page', () => {
    const spa = new RegExp(`^${vercel.rewrites[1].source}$`);
    expect(spa.test('/assets/index-old.js')).toBe(false);
    expect(spa.test('/tickets/123')).toBe(true);
    expect(spa.test('/')).toBe(true);
    const cached = vercel.headers.find((rule) => rule.source === '/assets/(.*)');
    expect(cached.headers).toContainEqual({
      key: 'Cache-Control',
      value: 'public, max-age=31536000, immutable',
    });
  });

  it('builds the frontend workspace into the directory Vercel serves', () => {
    expect(vercel.buildCommand).toBe('npm run build --workspace frontend');
    expect(vercel.outputDirectory).toBe('frontend/dist');
  });
});
