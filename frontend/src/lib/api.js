// The one API utility (ARC-11). Every request goes through `api()`, which:
// - calls the same-origin /api path, so the session cookie is sent (ARC-15);
// - sends the CSRF token on state-changing requests (SEC-03), fetching it if needed and
//   retrying once if the server says it is stale;
// - keeps the latest token from any response that returns one (login, logout, setup...);
// - turns error responses into ApiError { status, code, issues };
// - sends a File/Blob body as-is with its own type (image uploads, FB-01/FB-02).

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let csrfToken = null;

export class ApiError extends Error {
  constructor(status, code, issues = []) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

async function parse(response) {
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

const isBinary = (body) => typeof Blob !== 'undefined' && body instanceof Blob;

function request(path, method, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = isBinary(body)
      ? body.type || 'application/octet-stream'
      : 'application/json';
  }
  if (UNSAFE.has(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  return fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined || isBinary(body) ? body : JSON.stringify(body),
  });
}

// Fetches the current session; also refreshes the CSRF token for this browser.
export async function fetchSession() {
  const response = await request('/auth/session', 'GET');
  const data = await parse(response);
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'request_failed');
  csrfToken = data.csrfToken;
  return data;
}

export async function api(path, { method = 'GET', body } = {}) {
  const unsafe = UNSAFE.has(method);
  if (unsafe && !csrfToken) await fetchSession();

  let response = await request(path, method, body);
  let data = await parse(response);
  if (unsafe && response.status === 403 && data?.error === 'csrf_invalid') {
    await fetchSession();
    response = await request(path, method, body);
    data = await parse(response);
  }

  if (data && typeof data.csrfToken === 'string') csrfToken = data.csrfToken;
  if (!response.ok) {
    throw new ApiError(response.status, data?.error ?? 'request_failed', data?.issues ?? []);
  }
  return data;
}

// For tests.
export function resetApiState() {
  csrfToken = null;
}
