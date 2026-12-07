// HTTP security middleware: response headers and strict Origin validation (SEC-03).

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isSafeMethod = (method) => SAFE_METHODS.has(method);

// The API returns JSON only, so it can forbid all content loading and framing. API
// responses are not cacheable by default (they may contain personal data); a route can
// override Cache-Control when it serves public data.
export function securityHeaders({ secureCookies }) {
  return (_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
    });
    if (secureCookies) {
      res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

// Every state-changing request must carry an Origin header exactly equal to the frontend's
// origin. A missing, "null" or different Origin is rejected. `exemptPaths` is reserved for
// server-to-server callbacks (the Daraja callback, SEC-03), which are verified differently.
export function requireTrustedOrigin({ frontendOrigin, exemptPaths = [] }, onReject) {
  const exempt = new Set(exemptPaths);
  return (req, _res, next) => {
    if (isSafeMethod(req.method) || exempt.has(req.path)) return next();
    if (req.get('origin') === frontendOrigin) return next();
    return next(onReject());
  };
}
