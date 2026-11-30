/**
 * Shared HTTP middleware: request write-context, authentication, error responses.
 */
import { AppError } from '../core/errors.js';
import { createWriteContext } from '../core/records.js';
import { logError } from '../core/log.js';

/** Request metadata used for audit and login records. */
export function requestMeta(req) {
  return {
    ip: req.ip ?? '',
    userAgent: req.get('user-agent') ?? '',
    deviceId: req.get('x-device-id') || null,
    facilityCode: req.get('x-facility-code') || undefined,
  };
}

/**
 * Build `req.ctx` (the write context every service uses) for each request.
 * @param {{ db: import('knex').Knex, clock: any, now?: () => Date }} deps
 */
export function writeContext({ db, clock, now }) {
  return (req, _res, next) => {
    req.ctx = createWriteContext({ db, clock, now, deviceId: req.get('x-device-id') || null });
    next();
  };
}

/**
 * Require a valid access token. Sets req.auth and stamps the user on req.ctx.
 * Users who must change their password can only reach routes that opt in.
 * @param {{ authenticate: Function }} auth
 */
export function requireAuth(auth, { allowPasswordChange = false } = {}) {
  return async (req, _res, next) => {
    const header = req.get('authorization') ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m) return next(new AppError(401, 'AUTH_REQUIRED', 'Please sign in'));
    try {
      req.auth = await auth.authenticate(req.ctx, m[1].trim());
      req.ctx = {
        ...req.ctx,
        userId: req.auth.userId,
        deviceId: req.auth.deviceId ?? req.ctx.deviceId,
      };
      if (req.auth.mustChangePassword && !allowPasswordChange) {
        return next(
          new AppError(
            403,
            'PASSWORD_CHANGE_REQUIRED',
            'You must change your password before continuing',
          ),
        );
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function notFound(req, _res, next) {
  next(new AppError(404, 'ROUTE_NOT_FOUND', `No route for ${req.method} ${req.path}`));
}

/** Uniform JSON error body: { error: { code, message, details? } }. Never leaks internals. */
export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res
      .status(400)
      .json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON' } });
  }
  if (err?.type === 'entity.too.large') {
    return res
      .status(413)
      .json({ error: { code: 'TOO_LARGE', message: 'Request body is too large' } });
  }
  logError(err, { method: req.method, path: req.path });
  return res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. The error has been logged.' },
  });
}
