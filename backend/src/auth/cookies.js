// Cookie names, attributes, parsing and clearing (SEC-01, plan v2 §4).
//
// In production the "__Host-" prefix makes browsers refuse the cookie unless it is Secure,
// has Path=/ and no Domain, so a sibling subdomain cannot plant or overwrite it. Local
// development is plain HTTP, where the prefix (which requires Secure) cannot be used.

export function cookieNames({ secureCookies }) {
  const prefix = secureCookies ? '__Host-' : '';
  return Object.freeze({ session: `${prefix}eventos_session`, preAuth: `${prefix}eventos_pre` });
}

export function cookieOptions({ secureCookies }) {
  return { httpOnly: true, secure: secureCookies, sameSite: 'lax', path: '/' };
}

// Returns the first value for `name` in a Cookie header, or undefined. Values are not
// URL-decoded: every EventOS cookie holds a base64url token, and anything else is rejected
// by the token format check before use.
export function readCookie(header, name) {
  if (typeof header !== 'string' || header.length === 0) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

export function createCookieJar(config) {
  const names = cookieNames(config);
  const options = cookieOptions(config);
  return Object.freeze({
    names,
    readSession: (req) => readCookie(req.headers.cookie, names.session),
    readPreAuth: (req) => readCookie(req.headers.cookie, names.preAuth),
    // The browser drops the cookie when the session reaches its absolute expiry.
    setSession: (res, token, expiresAt) =>
      res.cookie(names.session, token, { ...options, expires: expiresAt }),
    // A browser-session cookie: it lasts until the browser is closed or login rotates it.
    setPreAuth: (res, value) => res.cookie(names.preAuth, value, options),
    clearSession: (res) => res.clearCookie(names.session, options),
    clearPreAuth: (res) => res.clearCookie(names.preAuth, options),
  });
}
