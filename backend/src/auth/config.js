// Authentication settings, read from server-side environment variables at startup.
// SESSION_SECRET is validated but NEVER included in error messages, logs or serialised output.
import { z } from 'zod';

export class AuthConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthConfigError';
  }
}

// D5 and the v2 plan: session lifetimes and housekeeping intervals.
export const SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;
export const SESSION_PURGE_INTERVAL_MS = 15 * 60 * 1000;

const noPlaceholderText = (schema) =>
  schema
    .refine((v) => v === v.trim(), { error: 'has leading or trailing whitespace' })
    .refine((v) => !/^["'`]|["'`]$/.test(v), { error: 'is wrapped in quotes (remove them)' })
    .refine((v) => !/[<>]/.test(v), {
      error: 'contains "<" or ">"; replace the whole placeholder, including the brackets',
    });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  SESSION_SECRET: noPlaceholderText(
    z.string({ error: 'is missing' }).min(1, { error: 'is missing', abort: true }),
  ).refine((v) => Buffer.byteLength(v) >= 32, { error: 'must be at least 32 characters long' }),
  FRONTEND_ORIGIN: noPlaceholderText(
    z.string({ error: 'is missing' }).min(1, { error: 'is missing', abort: true }),
  )
    .refine((v) => URL.canParse(v), { error: 'is not a valid URL', abort: true })
    .refine((v) => ['http:', 'https:'].includes(new URL(v).protocol), {
      error: 'must start with http:// or https://',
    })
    .refine((v) => new URL(v).origin === v, {
      error:
        'must be an origin only: scheme, host and optional port, with no path or trailing slash',
    }),
  // Number of reverse proxies in front of Express (Vercel rewrite -> Render). Never "true":
  // trusting every hop would let clients spoof their IP address through X-Forwarded-For.
  TRUST_PROXY: z
    .string()
    .default('0')
    .refine((v) => /^(?:[0-9]|10)$/.test(v), { error: 'must be a whole number from 0 to 10' }),
});

export function loadAuthConfig(env = process.env) {
  const result = schema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    SESSION_SECRET: env.SESSION_SECRET,
    FRONTEND_ORIGIN: env.FRONTEND_ORIGIN,
    TRUST_PROXY: env.TRUST_PROXY || undefined,
  });

  const problems = result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
  if (result.success && result.data.NODE_ENV === 'production') {
    if (new URL(result.data.FRONTEND_ORIGIN).protocol !== 'https:') {
      problems.push('FRONTEND_ORIGIN must use https:// in production');
    }
  }
  if (problems.length) {
    throw new AuthConfigError(
      `Authentication configuration is invalid: ${[...new Set(problems)].join('; ')}.`,
    );
  }

  const { NODE_ENV, SESSION_SECRET, FRONTEND_ORIGIN, TRUST_PROXY } = result.data;
  const isProduction = NODE_ENV === 'production';
  const config = {};
  Object.defineProperties(config, {
    nodeEnv: { value: NODE_ENV, enumerable: true },
    frontendOrigin: { value: FRONTEND_ORIGIN, enumerable: true },
    trustProxy: { value: Number(TRUST_PROXY), enumerable: true },
    // Production runs behind HTTPS; local development is plain HTTP on localhost.
    secureCookies: { value: isProduction, enumerable: true },
    // Non-enumerable getter keeps the secret out of JSON.stringify, spreads and console.log.
    sessionSecret: { get: () => SESSION_SECRET, enumerable: false },
  });
  return Object.freeze(config);
}
