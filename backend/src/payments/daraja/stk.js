// Daraja M-Pesa Express: STK Push (request a payment) and STK Push Query (ask Safaricom for
// the outcome). Credentials, the password, access tokens and the callback URL are never
// logged or included in errors; errors carry HTTP status and Daraja error codes only.
//
// STK Query is the authority on outcomes (Stage 10, D1): it is an authenticated call from
// this server to Safaricom, so a forged callback cannot imitate it. It returns the outcome
// (ResultCode) but not the amount or receipt number; the amount is the one this server
// requested, and the receipt only ever comes from a validated callback.

const PUSH_PATH = '/mpesa/stkpush/v1/processrequest';
const QUERY_PATH = '/mpesa/stkpushquery/v1/query';
const DEFAULT_TIMEOUT_MS = 15_000;

// `definite` is true only when Daraja clearly REFUSED the request, so no prompt can have
// been sent. Network errors, timeouts, 5xx and unreadable answers are NOT definite: Daraja
// may have accepted the request and the customer may be looking at a prompt.
export class DarajaRequestError extends Error {
  constructor(message, { status, code, definite = false } = {}) {
    super(message);
    this.name = 'DarajaRequestError';
    this.status = status;
    this.code = code;
    this.definite = definite;
  }
}

// YYYYMMDDHHmmss in Nairobi time (UTC+3, no daylight saving), as Daraja requires.
export function darajaTimestamp(date) {
  const nairobi = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  return nairobi.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export const darajaPassword = (shortcode, passkey, timestamp) =>
  Buffer.from(`${shortcode}${passkey}${timestamp}`, 'utf8').toString('base64');

// Maps an STK result code to a payment-attempt status. Only 0 is success; 1032 is the
// customer cancelling; 1037 (no response from the phone) and 1019 (expired) are timeouts;
// any other code is a definitive failure (e.g. 1 insufficient funds, 2001 wrong PIN).
export function statusForResultCode(code) {
  if (code === 0) return 'succeeded';
  if (code === 1032) return 'cancelled';
  if (code === 1037 || code === 1019) return 'timed_out';
  return 'failed';
}

const failureReason = (error) => (error?.name === 'TimeoutError' ? 'timed out' : 'network error');

export function createStkClient(
  config,
  auth,
  {
    fetch: fetchImpl = globalThis.fetch,
    now = () => new Date(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = {},
) {
  async function call(path, payload) {
    const token = await auth.getAccessToken();
    let response;
    try {
      response = await fetchImpl(`${config.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DarajaRequestError(`Could not reach Daraja (${failureReason(error)}).`);
    }
    let body;
    try {
      body = JSON.parse(await response.text());
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }

  const credentials = () => {
    const timestamp = darajaTimestamp(now());
    return {
      BusinessShortCode: config.shortcode,
      Password: darajaPassword(config.shortcode, config.passkey, timestamp),
      Timestamp: timestamp,
    };
  };

  return Object.freeze({
    // Sends the payment prompt to the customer's phone. Resolves with Safaricom's request
    // ids when Daraja accepts the request; throws DarajaRequestError otherwise.
    async push({ amountKes, phone, accountReference, description }) {
      const { status, body } = await call(PUSH_PATH, {
        ...credentials(),
        TransactionType: 'CustomerPayBillOnline',
        Amount: amountKes,
        PartyA: phone,
        PartyB: config.shortcode,
        PhoneNumber: phone,
        CallBackURL: config.callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: description,
      });
      const accepted =
        status === 200 &&
        String(body?.ResponseCode) === '0' &&
        typeof body?.CheckoutRequestID === 'string' &&
        typeof body?.MerchantRequestID === 'string';
      if (!accepted) {
        // Definite refusal: a readable 4xx answer, or a readable 200 whose ResponseCode is
        // not 0. Anything else (5xx, unreadable body, 200 without ids) is uncertain.
        const readable = body !== null && typeof body === 'object';
        const refused =
          readable &&
          ((status >= 400 && status < 500) ||
            (status === 200 &&
              body.ResponseCode !== undefined &&
              String(body.ResponseCode) !== '0'));
        throw new DarajaRequestError(
          `Daraja did not accept the payment request (HTTP ${status}).`,
          {
            status,
            code: typeof body?.errorCode === 'string' ? body.errorCode : null,
            definite: refused,
          },
        );
      }
      return {
        merchantRequestId: body.MerchantRequestID,
        checkoutRequestId: body.CheckoutRequestID,
      };
    },

    // Asks Safaricom for the outcome of an STK request. Returns
    //   { outcome: 'final', status, resultCode, resultDesc }   when Safaricom gives a result
    //   { outcome: 'unknown', reason }                          when it is still processing,
    //                                                           rate-limited or unreachable.
    // Never throws for Daraja-side problems: the caller simply tries again later.
    async query(checkoutRequestId) {
      let result;
      try {
        result = await call(QUERY_PATH, { ...credentials(), CheckoutRequestID: checkoutRequestId });
      } catch (error) {
        return { outcome: 'unknown', reason: error.message };
      }
      const { status, body } = result;
      const resultCode = Number(body?.ResultCode);
      const matches = body?.CheckoutRequestID === checkoutRequestId;
      if (
        status === 200 &&
        String(body?.ResponseCode) === '0' &&
        matches &&
        body?.ResultCode !== undefined &&
        Number.isInteger(resultCode)
      ) {
        const desc = typeof body.ResultDesc === 'string' ? body.ResultDesc.slice(0, 500) : null;
        return {
          outcome: 'final',
          status: statusForResultCode(resultCode),
          resultCode,
          resultDesc: desc,
        };
      }
      // e.g. errorCode 500.001.1001 "The transaction is being processed", rate limits.
      const code = typeof body?.errorCode === 'string' ? body.errorCode : `HTTP ${status}`;
      return { outcome: 'unknown', reason: `not final yet (${code})` };
    },
  });
}
