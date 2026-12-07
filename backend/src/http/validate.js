// Request validation at the route boundary (ST-04). Returns parsed data or throws a 400
// with issues that name the field and the problem but never echo the submitted values.
import { HttpError } from './errors.js';

export function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    code: issue.code,
    message: issue.message,
    ...(issue.code === 'unrecognized_keys' ? { keys: issue.keys } : {}),
  }));
  throw new HttpError(400, 'validation_failed', { issues });
}
