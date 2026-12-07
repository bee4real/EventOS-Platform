// Analytics service connection (ARC-08), read from server-side environment variables.
// Values are validated but NEVER included in error messages, logs or serialised output.
// Forecasting is optional: without a valid configuration EventOS runs normally and forecasts
// report "unavailable"; Stage 12 analytics never depend on it.

export class AnalyticsConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AnalyticsConfigError';
  }
}

export const MIN_TOKEN_LENGTH = 32;

const problem = (value) => {
  if (value === undefined || value === '') return 'is missing';
  if (value !== value.trim()) return 'has leading or trailing whitespace';
  if (/[<>]/.test(value)) return 'is still a placeholder';
  return null;
};

export function loadAnalyticsConfig(env = process.env) {
  const urlProblem = problem(env.ANALYTICS_URL);
  if (urlProblem) throw new AnalyticsConfigError(`ANALYTICS_URL ${urlProblem}.`);
  if (!URL.canParse(env.ANALYTICS_URL) || !/^https?:$/.test(new URL(env.ANALYTICS_URL).protocol)) {
    throw new AnalyticsConfigError('ANALYTICS_URL must be an http:// or https:// URL.');
  }
  const tokenProblem = problem(env.ANALYTICS_SERVICE_TOKEN);
  if (tokenProblem) throw new AnalyticsConfigError(`ANALYTICS_SERVICE_TOKEN ${tokenProblem}.`);
  if (env.ANALYTICS_SERVICE_TOKEN.length < MIN_TOKEN_LENGTH) {
    throw new AnalyticsConfigError(
      `ANALYTICS_SERVICE_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters.`,
    );
  }

  const config = {};
  Object.defineProperties(config, {
    url: { value: env.ANALYTICS_URL.replace(/\/+$/, ''), enumerable: true },
    // Non-enumerable: kept out of JSON.stringify, spreads and console.log.
    token: { value: env.ANALYTICS_SERVICE_TOKEN, enumerable: false },
  });
  return Object.freeze(config);
}
