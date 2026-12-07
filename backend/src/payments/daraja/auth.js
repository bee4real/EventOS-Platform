// Daraja OAuth: obtains and caches an access token for the M-Pesa Express (STK Push) APIs.
// The consumer key/secret, the Authorization header and the token are NEVER logged or
// included in error messages.

const TOKEN_PATH = '/oauth/v1/generate?grant_type=client_credentials';
const DEFAULT_TIMEOUT_MS = 10_000;
// Refresh slightly before Daraja's stated expiry so a token never expires mid-request.
const EXPIRY_MARGIN_MS = 60_000;
// Daraja issues tokens for about an hour (expires_in 3599). Never trust a longer lifetime,
// so a malformed response can't keep a stale token cached.
const MAX_TOKEN_LIFETIME_SECONDS = 3600;

const failureReason = (error) => (error?.name === 'TimeoutError' ? 'timed out' : 'network error');

export class DarajaAuthError extends Error {
  constructor(message, { status } = {}) {
    super(message);
    this.name = 'DarajaAuthError';
    this.status = status;
  }
}

export function buildBasicAuthHeader(consumerKey, consumerSecret) {
  return `Basic ${Buffer.from(`${consumerKey}:${consumerSecret}`, 'utf8').toString('base64')}`;
}

function errorCodeFrom(text) {
  try {
    const code = JSON.parse(text)?.errorCode;
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

export function createDarajaAuth(
  config,
  { fetch: fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  let cached = null; // { token, expiresAt }
  let inFlight = null; // shared promise so concurrent callers make one request

  async function requestToken() {
    let response;
    try {
      response = await fetchImpl(`${config.baseUrl}${TOKEN_PATH}`, {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(config.consumerKey, config.consumerSecret),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new DarajaAuthError(
        `Could not reach the Daraja OAuth endpoint (${failureReason(error)}).`,
      );
    }

    // The timeout signal also covers reading the body, so this can fail too.
    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw new DarajaAuthError(
        `Could not read the Daraja OAuth response (${failureReason(error)}).`,
        { status: response.status },
      );
    }

    if (!response.ok) {
      // Daraja answers invalid consumer credentials with HTTP 400 and an empty body.
      if (response.status === 400 && text.length === 0) {
        throw new DarajaAuthError(
          'Daraja rejected the consumer key/secret (HTTP 400, empty response). Check that ' +
            'DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET belong to the sandbox app and ' +
            'contain no quotes, spaces or angle brackets.',
          { status: 400 },
        );
      }
      const code = errorCodeFrom(text);
      throw new DarajaAuthError(
        `Daraja OAuth request failed (HTTP ${response.status}${code ? `, errorCode ${code}` : ''}).`,
        { status: response.status },
      );
    }

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new DarajaAuthError('Daraja OAuth returned a response that is not JSON.', {
        status: response.status,
      });
    }

    const expiresInSeconds = Number(body?.expires_in);
    if (typeof body?.access_token !== 'string' || body.access_token.length === 0) {
      throw new DarajaAuthError('Daraja OAuth response did not include an access token.');
    }
    if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
      throw new DarajaAuthError('Daraja OAuth response had an invalid expires_in value.');
    }

    const lifetimeSeconds = Math.min(expiresInSeconds, MAX_TOKEN_LIFETIME_SECONDS);
    return { token: body.access_token, expiresAt: now() + lifetimeSeconds * 1000 };
  }

  return {
    // Returns a valid access token, reusing the cached one until shortly before it expires.
    async getAccessToken() {
      if (cached && now() < cached.expiresAt - EXPIRY_MARGIN_MS) return cached.token;
      if (!inFlight) {
        inFlight = requestToken()
          .then((result) => {
            cached = result;
            return result;
          })
          .finally(() => {
            inFlight = null;
          });
      }
      return (await inFlight).token;
    },

    // Seconds until the cached token is refreshed (0 if none). Safe to log.
    secondsUntilRefresh() {
      if (!cached) return 0;
      return Math.max(0, Math.floor((cached.expiresAt - EXPIRY_MARGIN_MS - now()) / 1000));
    },

    clearCache() {
      cached = null;
    },
  };
}
