// Unit tests for the M-Pesa building blocks: phone handling, the STK client and the
// checkout configuration. Daraja is always a fake here; nothing reaches Safaricom.
import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { loadCheckoutConfig, loadDarajaConfig } from './daraja/config.js';
import {
  createStkClient,
  darajaPassword,
  darajaTimestamp,
  statusForResultCode,
} from './daraja/stk.js';
import { parseStkCallback } from './payments.service.js';
import { maskPhone, normaliseMpesaPhone } from './phone.js';

const FAKE_TOKEN = 'fakeCallbackTokenForUnitTestsOnly_0123456789abcdef';
const baseEnv = {
  DARAJA_ENV: 'sandbox',
  DARAJA_CONSUMER_KEY: 'fake-key',
  DARAJA_CONSUMER_SECRET: 'fake-secret',
  DARAJA_SHORTCODE: '174379',
  DARAJA_PASSKEY: 'fake-passkey',
  DARAJA_CALLBACK_URL: 'https://example-tunnel.test',
  DARAJA_CALLBACK_TOKEN: FAKE_TOKEN,
};

describe('M-Pesa phone numbers', () => {
  it.each([
    ['0708374149', '254708374149'],
    ['+254708374149', '254708374149'],
    ['254708374149', '254708374149'],
    ['0110 123 456', '254110123456'],
    ['0708-374-149', '254708374149'],
  ])('normalises %s', (input, expected) => {
    expect(normaliseMpesaPhone(input)).toBe(expected);
  });

  it.each(['', '0808374149', '07083741', '2547083741490', '+1 555 0100', null])(
    'rejects %s',
    (input) => expect(normaliseMpesaPhone(input)).toBeNull(),
  );

  it('masks numbers for logs and organiser views', () => {
    expect(maskPhone('254708374149')).toBe('2547****149');
  });
});

describe('Daraja request details', () => {
  it('builds the timestamp in Nairobi time and the password from it', () => {
    const ts = darajaTimestamp(new Date('2026-11-13T21:30:05Z'));
    expect(ts).toBe('20261114003005');
    expect(Buffer.from(darajaPassword('174379', 'pk', ts), 'base64').toString()).toBe(
      `174379pk${ts}`,
    );
  });

  it.each([
    [0, 'succeeded'],
    [1032, 'cancelled'],
    [1037, 'timed_out'],
    [1019, 'timed_out'],
    [1, 'failed'],
    [2001, 'failed'],
  ])('maps result code %i to %s', (code, status) => {
    expect(statusForResultCode(code)).toBe(status);
  });
});

function fakeFetch(handler) {
  return vi.fn(async (url, init) => {
    const [status, body] = await handler(new URL(url).pathname, JSON.parse(init.body));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  });
}

const fakeAuth = { getAccessToken: async () => 'fake-access-token' };

describe('STK client', () => {
  const config = loadCheckoutConfig(baseEnv);

  it('sends the STK push with the callback URL and returns request ids', async () => {
    const fetch = fakeFetch(() => [
      200,
      { ResponseCode: '0', MerchantRequestID: 'm-1', CheckoutRequestID: 'ws_CO_1' },
    ]);
    const stk = createStkClient(config, fakeAuth, {
      fetch,
      now: () => new Date('2026-11-13T09:00:00Z'),
    });
    const ids = await stk.push({
      amountKes: 1500,
      phone: '254708374149',
      accountReference: 'ABC123XYZ9',
      description: 'EventOS tickets',
    });
    expect(ids).toEqual({ merchantRequestId: 'm-1', checkoutRequestId: 'ws_CO_1' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest');
    expect(init.headers.Authorization).toBe('Bearer fake-access-token');
    const sent = JSON.parse(init.body);
    expect(sent).toMatchObject({
      BusinessShortCode: '174379',
      TransactionType: 'CustomerPayBillOnline',
      Amount: 1500,
      PartyA: '254708374149',
      PhoneNumber: '254708374149',
      CallBackURL: `https://example-tunnel.test/api/payments/stk/callback/${FAKE_TOKEN}`,
      Timestamp: '20261113120000',
    });
  });

  it('throws without secrets when Daraja refuses the push', async () => {
    const stk = createStkClient(config, fakeAuth, {
      fetch: fakeFetch(() => [400, { errorCode: '400.002.02', errorMessage: 'Bad Request' }]),
    });
    const error = await stk
      .push({ amountKes: 1, phone: '254708374149', accountReference: 'A', description: 'x' })
      .catch((e) => e);
    expect(error).toMatchObject({ name: 'DarajaRequestError', status: 400, code: '400.002.02' });
    expect(`${error.message} ${inspect(error)}`).not.toMatch(
      /fake-passkey|fake-secret|fake-access-token|fakeCallbackToken/,
    );
  });

  it.each([
    ['a readable 4xx refusal', () => [400, { errorCode: '400.002.02' }], true],
    ['a readable 200 with a non-zero ResponseCode', () => [200, { ResponseCode: '1' }], true],
    ['a 5xx answer', () => [503, { errorCode: '503.001.01' }], false],
    ['an unreadable answer', () => [502, '<html>bad gateway</html>'], false],
    ['a 200 without request ids', () => [200, { ResponseCode: '0' }], false],
  ])('classifies %s (definite refusal: %s)', async (_label, reply, definite) => {
    const stk = createStkClient(config, fakeAuth, { fetch: fakeFetch(reply) });
    const error = await stk
      .push({ amountKes: 1, phone: '254708374149', accountReference: 'A', description: 'x' })
      .catch((e) => e);
    expect(error.definite).toBe(definite);
  });

  it('treats network failures and timeouts on push as uncertain', async () => {
    const stk = createStkClient(config, fakeAuth, {
      fetch: vi.fn(async () => {
        throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      }),
    });
    const error = await stk
      .push({ amountKes: 1, phone: '254708374149', accountReference: 'A', description: 'x' })
      .catch((e) => e);
    expect(error).toMatchObject({ name: 'DarajaRequestError', definite: false });
  });

  it('treats a query as final only with a matching id and a result code', async () => {
    const stk = createStkClient(config, fakeAuth, {
      fetch: fakeFetch((_path, body) => [
        200,
        {
          ResponseCode: '0',
          CheckoutRequestID: body.CheckoutRequestID,
          ResultCode: '1032',
          ResultDesc: 'Request cancelled by user',
        },
      ]),
    });
    expect(await stk.query('ws_CO_9')).toEqual({
      outcome: 'final',
      status: 'cancelled',
      resultCode: 1032,
      resultDesc: 'Request cancelled by user',
    });
  });

  it.each([
    [
      'still processing',
      [500, { errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }],
    ],
    ['rate limited', [429, { errorCode: 'SpikeArrest' }]],
    [
      'an answer about another request',
      [200, { ResponseCode: '0', CheckoutRequestID: 'other', ResultCode: '0' }],
    ],
    ['no result code', [200, { ResponseCode: '0', CheckoutRequestID: 'ws_CO_9' }]],
    ['not JSON', [502, '<html>bad gateway</html>']],
  ])('treats %s as unknown', async (_label, reply) => {
    const stk = createStkClient(config, fakeAuth, { fetch: fakeFetch(() => reply) });
    expect((await stk.query('ws_CO_9')).outcome).toBe('unknown');
  });

  it('treats a network failure as unknown', async () => {
    const stk = createStkClient(config, fakeAuth, {
      fetch: vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    });
    expect((await stk.query('ws_CO_9')).outcome).toBe('unknown');
  });
});

describe('parseStkCallback', () => {
  const callback = (stk) => ({ Body: { stkCallback: stk } });

  it('keeps only validated fields from a success callback', () => {
    expect(
      parseStkCallback(
        callback({
          MerchantRequestID: 'm-1',
          CheckoutRequestID: 'ws_CO_1',
          ResultCode: 0,
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 1500 },
              { Name: 'MpesaReceiptNumber', Value: 'TK12345678' },
              { Name: 'PhoneNumber', Value: 254708374149 },
              { Name: 'TransactionDate', Value: 20261113120000 },
            ],
          },
        }),
      ),
    ).toEqual({
      checkout_request_id: 'ws_CO_1',
      merchant_request_id: 'm-1',
      result_code: 0,
      amount_kes: 1500,
      receipt_number: 'TK12345678',
      phone_number: '254708374149',
    });
  });

  it('drops malformed metadata and ignores metadata on failures', () => {
    const parsed = parseStkCallback(
      callback({
        MerchantRequestID: 'm-1',
        CheckoutRequestID: 'ws_CO_1',
        ResultCode: 0,
        CallbackMetadata: { Item: [{ Name: 'MpesaReceiptNumber', Value: "x'; DROP" }] },
      }),
    );
    expect(parsed).toMatchObject({ receipt_number: null, amount_kes: null, phone_number: null });
    expect(
      parseStkCallback(
        callback({
          MerchantRequestID: 'm-1',
          CheckoutRequestID: 'ws_CO_1',
          ResultCode: 1032,
          CallbackMetadata: { Item: [{ Name: 'Amount', Value: 5 }] },
        }),
      ).amount_kes,
    ).toBeNull();
  });

  it.each([
    {},
    callback({ CheckoutRequestID: 'x' }),
    callback({ MerchantRequestID: 'm', CheckoutRequestID: 'c', ResultCode: 'abc' }),
  ])('rejects malformed payload %#', (payload) => expect(parseStkCallback(payload)).toBeNull());
});

describe('checkout configuration (D5)', () => {
  it('keeps the callback token and full callback URL out of serialisation', () => {
    const config = loadCheckoutConfig(baseEnv);
    const shown = `${JSON.stringify(config)} ${inspect(config, { showHidden: true })}`;
    expect(shown).not.toContain(FAKE_TOKEN);
    expect(config.callbackOrigin).toBe('https://example-tunnel.test');
  });

  it.each([
    [{ DARAJA_CALLBACK_TOKEN: undefined }, 'DARAJA_CALLBACK_TOKEN is missing'],
    [
      { DARAJA_CALLBACK_TOKEN: 'short-token' },
      'DARAJA_CALLBACK_TOKEN must be at least 32 random bytes',
    ],
    [{ DARAJA_CALLBACK_URL: 'http://example-tunnel.test' }, 'must use https://'],
    [{ DARAJA_CALLBACK_URL: 'https://example-tunnel.test/api/callback' }, 'origin only'],
    [{ DARAJA_ENV: 'production' }, 'DARAJA_ENV must be "sandbox"'],
  ])('rejects %o without echoing values', (override, message) => {
    let error;
    try {
      loadCheckoutConfig({ ...baseEnv, ...override });
    } catch (e) {
      error = e;
    }
    expect(error?.message).toContain(message);
    expect(error.message).not.toContain(FAKE_TOKEN);
  });

  it('allows the fake Daraja server only in tests and only on loopback', () => {
    const test = loadDarajaConfig({
      ...baseEnv,
      NODE_ENV: 'test',
      DARAJA_TEST_BASE_URL: 'http://127.0.0.1:3200',
    });
    expect(test.baseUrl).toBe('http://127.0.0.1:3200');
    expect(() =>
      loadDarajaConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        DARAJA_TEST_BASE_URL: 'http://127.0.0.1:3200',
      }),
    ).toThrow(/only allowed in tests/);
    expect(() =>
      loadDarajaConfig({
        ...baseEnv,
        NODE_ENV: 'test',
        DARAJA_TEST_BASE_URL: 'http://evil.example',
      }),
    ).toThrow(/only allowed in tests/);
  });

  it('still loads without callback settings for the OAuth check script', () => {
    const { DARAJA_CALLBACK_TOKEN: _t, DARAJA_CALLBACK_URL: _u, ...oauthOnly } = baseEnv;
    expect(loadDarajaConfig(oauthOnly).callbackUrl).toBeNull();
  });
});
