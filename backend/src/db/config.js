// PostgreSQL connection settings, read from server-side environment variables.
// The connection string (which contains the password) is validated but NEVER included in
// error messages, logs or serialised output.
import { z } from 'zod';

export class DatabaseConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DatabaseConfigError';
  }
}

// Every message describes the problem without repeating the value.
const connectionStringSchema = z
  .string({ error: 'is missing' })
  .min(1, { error: 'is missing', abort: true })
  .refine((v) => v === v.trim(), { error: 'has leading or trailing whitespace' })
  .refine((v) => !/^["'`]|["'`]$/.test(v), { error: 'is wrapped in quotes (remove them)' })
  .refine((v) => !/[<>]/.test(v), {
    error: 'contains "<" or ">"; replace the whole placeholder, including the brackets',
  })
  .refine((v) => URL.canParse(v), { error: 'is not a valid URL' })
  .refine((v) => !URL.canParse(v) || ['postgres:', 'postgresql:'].includes(new URL(v).protocol), {
    error: 'must start with postgres:// or postgresql://',
  })
  .refine((v) => !URL.canParse(v) || new URL(v).pathname.length > 1, {
    error: 'must name a database (…/database_name)',
  });

export function loadDatabaseConfig(env = process.env, variableName = 'DATABASE_URL') {
  const result = connectionStringSchema.safeParse(env[variableName]);
  if (!result.success) {
    const problems = [...new Set(result.error.issues.map((issue) => issue.message))];
    throw new DatabaseConfigError(
      `Database configuration is invalid: ${variableName} ${problems.join('; ')}.`,
    );
  }

  const connectionString = result.data;
  const url = new URL(connectionString);

  const config = {};
  Object.defineProperties(config, {
    // Non-secret details, safe to log.
    host: { value: url.hostname, enumerable: true },
    port: { value: Number(url.port || 5432), enumerable: true },
    database: { value: decodeURIComponent(url.pathname.slice(1)), enumerable: true },
    user: { value: decodeURIComponent(url.username), enumerable: true },
    // The full string includes the password: a non-enumerable getter keeps it out of
    // JSON.stringify, spreads, console.log and util.inspect (even with showHidden).
    connectionString: { get: () => connectionString, enumerable: false },
  });
  return Object.freeze(config);
}
