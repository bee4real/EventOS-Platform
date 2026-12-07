// Daraja (M-Pesa Express) configuration, read from server-side environment variables.
// Values are validated but NEVER included in error messages, logs or serialised output.

// Only the sandbox is enabled during development (DECISIONS.md PAY-01).
// The base URL is derived from DARAJA_ENV, so no separate URL variable is needed.
const BASE_URLS = Object.freeze({
  sandbox: 'https://sandbox.safaricom.co.ke',
});

// Where Daraja sends STK Push results. The secret token is appended by the backend.
export const CALLBACK_PATH = '/api/payments/stk/callback';

const REQUIRED = [
  'DARAJA_ENV',
  'DARAJA_CONSUMER_KEY',
  'DARAJA_CONSUMER_SECRET',
  'DARAJA_SHORTCODE',
  'DARAJA_PASSKEY',
];

export class DarajaConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DarajaConfigError';
  }
}

// Describes what is wrong with a value without revealing the value itself.
function describeProblem(value) {
  if (value === undefined || value === '') return 'is missing';
  if (value !== value.trim()) return 'has leading or trailing whitespace';
  if (/^["'`]|["'`]$/.test(value)) return 'is wrapped in quotes (remove them)';
  if (/[<>]/.test(value)) {
    return 'contains "<" or ">"; paste the value without the placeholder brackets';
  }
  return null;
}

const isLoopbackHttp = (url) =>
  url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);

// Settings needed only for checkout (callback URL and token). The OAuth check script works
// without them, so they are validated separately (see loadCheckoutConfig).
function callbackProblems(env, allowLoopback) {
  const problems = [];
  const url = env.DARAJA_CALLBACK_URL;
  const urlProblem = describeProblem(url);
  if (urlProblem) {
    problems.push(`DARAJA_CALLBACK_URL ${urlProblem}`);
  } else if (!URL.canParse(url)) {
    problems.push('DARAJA_CALLBACK_URL is not a valid URL');
  } else {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && !(allowLoopback && isLoopbackHttp(parsed))) {
      problems.push('DARAJA_CALLBACK_URL must use https:// (for example your ngrok address)');
    }
    if (parsed.origin !== url) {
      problems.push(
        'DARAJA_CALLBACK_URL must be the public origin only (scheme and host, no path or trailing slash)',
      );
    }
  }
  const token = env.DARAJA_CALLBACK_TOKEN;
  const tokenProblem = describeProblem(token);
  if (tokenProblem) {
    problems.push(`DARAJA_CALLBACK_TOKEN ${tokenProblem}`);
  } else if (!/^[A-Za-z0-9_-]{43,128}$/.test(token)) {
    problems.push(
      'DARAJA_CALLBACK_TOKEN must be at least 32 random bytes, base64url-encoded (43+ characters of A-Z, a-z, 0-9, - or _)',
    );
  }
  return problems;
}

export function loadDarajaConfig(env = process.env, { requireCallback = false } = {}) {
  const problems = [];

  for (const name of REQUIRED) {
    const problem = describeProblem(env[name]);
    if (problem) problems.push(`${name} ${problem}`);
  }

  const environment = env.DARAJA_ENV;
  if (environment && !describeProblem(environment) && !Object.hasOwn(BASE_URLS, environment)) {
    problems.push('DARAJA_ENV must be "sandbox" (live M-Pesa is not enabled during development)');
  }

  const shortcode = env.DARAJA_SHORTCODE;
  if (shortcode && !describeProblem(shortcode) && !/^\d+$/.test(shortcode)) {
    problems.push('DARAJA_SHORTCODE must contain digits only');
  }

  // Automated tests point at a local fake Daraja server. This override is honoured ONLY when
  // NODE_ENV=test and only for a loopback http:// address, so it can never redirect real
  // payment traffic.
  const isTest = env.NODE_ENV === 'test';
  let baseUrl = BASE_URLS[environment];
  if (env.DARAJA_TEST_BASE_URL) {
    const parsed = URL.canParse(env.DARAJA_TEST_BASE_URL) && new URL(env.DARAJA_TEST_BASE_URL);
    if (!isTest || !parsed || !isLoopbackHttp(parsed)) {
      problems.push('DARAJA_TEST_BASE_URL is only allowed in tests, as a local http:// address');
    } else {
      baseUrl = parsed.origin;
    }
  }

  if (requireCallback) problems.push(...callbackProblems(env, isTest));

  if (problems.length > 0) {
    throw new DarajaConfigError(`Daraja configuration is invalid: ${problems.join('; ')}.`);
  }

  const { DARAJA_CONSUMER_KEY: key, DARAJA_CONSUMER_SECRET: secret, DARAJA_PASSKEY: passkey } = env;
  const callbackToken = env.DARAJA_CALLBACK_TOKEN || null;
  const callbackOrigin = env.DARAJA_CALLBACK_URL || null;

  const config = {};
  // Non-secret settings are ordinary properties.
  Object.defineProperties(config, {
    environment: { value: environment, enumerable: true },
    baseUrl: { value: baseUrl, enumerable: true },
    shortcode: { value: shortcode, enumerable: true },
    callbackOrigin: { value: callbackOrigin, enumerable: true },
    // Secrets are non-enumerable getters over closure variables, so they don't appear in
    // JSON.stringify, spreads, structuredClone or console.log, and util.inspect with
    // showHidden (console.dir, debuggers) shows "[Getter]" instead of the value.
    consumerKey: { get: () => key, enumerable: false },
    consumerSecret: { get: () => secret, enumerable: false },
    passkey: { get: () => passkey, enumerable: false },
    callbackToken: { get: () => callbackToken, enumerable: false },
    // The full callback URL contains the token, so it is secret too.
    callbackUrl: {
      get: () =>
        callbackOrigin && callbackToken
          ? `${callbackOrigin}${CALLBACK_PATH}/${callbackToken}`
          : null,
      enumerable: false,
    },
  });
  return Object.freeze(config);
}

// Checkout needs the callback URL and token as well as the OAuth settings.
export const loadCheckoutConfig = (env = process.env) =>
  loadDarajaConfig(env, { requireCallback: true });
