// Route guards. The request must carry a live session (see auth/index.js loadSession), and
// role-restricted routes check the role stored with the user in the database (SEC-05).
// Event-ownership guards are added alongside these in Stage 6.
import { HttpError } from '../http/errors.js';

export function requireAuth(req, _res, next) {
  if (!req.auth) return next(new HttpError(401, 'unauthenticated'));
  return next();
}

export function requireRole(...roles) {
  const allowed = new Set(roles);
  return (req, _res, next) => {
    if (!req.auth) return next(new HttpError(401, 'unauthenticated'));
    if (!allowed.has(req.auth.role)) return next(new HttpError(403, 'forbidden'));
    return next();
  };
}
