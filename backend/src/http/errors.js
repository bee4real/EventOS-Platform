// One JSON error shape for the whole API: { error: code, issues? }. Responses never include
// stack traces, SQL, internal messages or secrets; the server log gets an error code only.

export class HttpError extends Error {
  constructor(status, code, { issues } = {}) {
    super(code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    if (issues) this.issues = issues;
  }
}

// Errors raised by Express's JSON body parser, mapped to stable codes.
function bodyParserError(error) {
  if (error?.type === 'entity.too.large') return new HttpError(413, 'payload_too_large');
  if (error?.type === 'entity.parse.failed') return new HttpError(400, 'invalid_json');
  if (typeof error?.type === 'string' && error.status >= 400 && error.status < 500) {
    return new HttpError(error.status === 415 ? 415 : 400, 'bad_request');
  }
  return null;
}

// Express error handler (four arguments are required for Express to treat it as one).
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  const known = error instanceof HttpError ? error : bodyParserError(error);
  if (known) {
    const body = { error: known.code };
    if (known.issues) body.issues = known.issues;
    return res.status(known.status).json(body);
  }
  console.error(`Unhandled request error (${error?.code ?? error?.name ?? 'error'}).`);
  return res.status(500).json({ error: 'internal_error' });
}
