import { describe, expect, it, vi } from 'vitest';
import { DarajaAuthError, buildBasicAuthHeader, createDarajaAuth } from './auth.js';
import { loadDarajaConfig } from './config.js';

// Obviously fake test values; never real credentials. No test touches the network.
const KEY = 'fakeConsumerKeyForTests0001';
const SECRET = 'fakeConsumerSecretForTests0002';
const FAKE_TOKEN = 'fakeAccessTokenForTests';

const config = loadDarajaConfig({
  DARAJA_ENV: 'sandbox',
  DARAJA_CONSUMER_KEY: KEY,
  DARAJA_CONSUMER_SECRET: SECRET,
  DARAJA_SHORTCODE: '174379',
  DARAJA_PASSKEY: 'fakePasskeyForTests0003',
});

const reply = (status, body, contentType = 'application/json') =>
  new Response(body, { status, headers: { 'content-type': contentType } });

const tokenReply = (expiresIn = '3599') =>
  reply(200, JSON.stringify({ access_token: FAKE_TOKEN, expires_in: expiresIn }));

async function authError(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected getAccessToken to reject');
}

describe('buildBasicAuthHeader', () => {
  it('base64-encodes "key:secret" as Daraja expects', () => {
    const header = buildBasicAuthHeader(KEY, SECRET);
    expect(header.startsWith('Basic ')).toBe(true);
    expect(Buffer.from(header.slice(6), 'base64').toString('utf8')).toBe(`${KEY}:${SECRET}`);
  });
});

describe('createDarajaAuth', () => {
  it('sends GET with Basic auth to the sandbox client_credentials endpoint', async () => {
    const fetch = vi.fn().mockResolvedValue(tokenReply());
    const auth = createDarajaAuth(config, { fetch });

    await expect(auth.getAccessToken()).resolves.toBe(FAKE_TOKEN);

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(
      'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials',
    );
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe(buildBasicAuthHeader(KEY, SECRET));
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reuses the cached token until shortly before it expires, then refreshes', async () => {
    let clock = 1_000_000;
    const fetch = vi.fn().mockImplementation(async () => tokenReply('3599'));
    const auth = createDarajaAuth(config, { fetch, now: () => clock });

    await auth.getAccessToken();
    clock += 30 * 60 * 1000; // 30 minutes later: still cached
    await auth.getAccessToken();
    expect(fetch).toHaveBeenCalledTimes(1);

    clock += 29 * 60 * 1000; // inside the 60-second refresh margin
    await auth.getAccessToken();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('makes a single request when called concurrently', async () => {
    const fetch = vi.fn().mockImplementation(async () => tokenReply());
    const auth = createDarajaAuth(config, { fetch });
    const tokens = await Promise.all([
      auth.getAccessToken(),
      auth.getAccessToken(),
      auth.getAccessToken(),
    ]);
    expect(tokens).toEqual([FAKE_TOKEN, FAKE_TOKEN, FAKE_TOKEN]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  // Reproduces the original failure: Daraja's response to invalid consumer credentials.
  it('explains HTTP 400 with an empty body as rejected credentials', async () => {
    const fetch = vi.fn().mockResolvedValue(reply(400, '', 'text/plain'));
    const error = await authError(createDarajaAuth(config, { fetch }).getAccessToken());
    expect(error).toBeInstanceOf(DarajaAuthError);
    expect(error.status).toBe(400);
    expect(error.message).toContain('rejected the consumer key/secret');
  });

  it('reports Daraja error codes without exposing credentials', async () => {
    const body = JSON.stringify({
      requestId: 'x',
      errorCode: '400.008.01',
      errorMessage: 'Invalid Authentication passed',
    });
    const fetch = vi.fn().mockResolvedValue(reply(400, body));
    const error = await authError(createDarajaAuth(config, { fetch }).getAccessToken());
    expect(error.message).toContain('errorCode 400.008.01');
    for (const secret of [KEY, SECRET, buildBasicAuthHeader(KEY, SECRET)]) {
      expect(error.message).not.toContain(secret);
    }
  });

  it('rejects responses without a usable token', async () => {
    const noToken = vi.fn().mockResolvedValue(reply(200, JSON.stringify({ expires_in: '3599' })));
    await expect(createDarajaAuth(config, { fetch: noToken }).getAccessToken()).rejects.toThrow(
      'did not include an access token',
    );

    const badExpiry = vi
      .fn()
      .mockResolvedValue(
        reply(200, JSON.stringify({ access_token: FAKE_TOKEN, expires_in: 'soon' })),
      );
    await expect(createDarajaAuth(config, { fetch: badExpiry }).getAccessToken()).rejects.toThrow(
      'invalid expires_in',
    );

    const notJson = vi.fn().mockResolvedValue(reply(200, '<html>', 'text/html'));
    await expect(createDarajaAuth(config, { fetch: notJson }).getAccessToken()).rejects.toThrow(
      'not JSON',
    );
  });

  it('reports timeouts and network failures without details that could leak secrets', async () => {
    const timeout = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
    await expect(createDarajaAuth(config, { fetch: timeout }).getAccessToken()).rejects.toThrow(
      '(timed out)',
    );

    const offline = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(createDarajaAuth(config, { fetch: offline }).getAccessToken()).rejects.toThrow(
      '(network error)',
    );
  });

  it('wraps failures while reading the response body (e.g. timeout mid-body)', async () => {
    const brokenBody = {
      ok: true,
      status: 200,
      text: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
    };
    const fetch = vi.fn().mockResolvedValue(brokenBody);
    const error = await authError(createDarajaAuth(config, { fetch }).getAccessToken());
    expect(error).toBeInstanceOf(DarajaAuthError);
    expect(error.message).toBe('Could not read the Daraja OAuth response (timed out).');
  });

  it('never caches a token for longer than an hour, whatever expires_in says', async () => {
    let clock = 0;
    const fetch = vi.fn().mockImplementation(async () => tokenReply(String(7 * 24 * 3600)));
    const auth = createDarajaAuth(config, { fetch, now: () => clock });

    await auth.getAccessToken();
    expect(auth.secondsUntilRefresh()).toBe(3600 - 60);
    clock += 3600 * 1000; // an hour later the token must be refreshed
    await auth.getAccessToken();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not cache failures', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply(400, '', 'text/plain'))
      .mockResolvedValueOnce(tokenReply());
    const auth = createDarajaAuth(config, { fetch });
    await expect(auth.getAccessToken()).rejects.toBeInstanceOf(DarajaAuthError);
    await expect(auth.getAccessToken()).resolves.toBe(FAKE_TOKEN);
  });
});
