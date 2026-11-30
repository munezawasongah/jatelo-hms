/**
 * Shared HTTP middleware: request write-context, authentication, permission checks, audited
 * changes, error responses.
 */
import { AppError } from '../core/errors.js';
import { createWriteContext, withTrx } from '../core/records.js';
import { logError } from '../core/log.js';
import { effectivePermissions } from '../modules/rbac/service.js';
import { recordAudit } from '../modules/audit/service.js';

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
    // Who and where, for the audit trail. Filled in further by requireAuth.
    req.ctx.meta = {
      ip: req.ip ?? '',
      userAgent: req.get('user-agent') ?? '',
      sessionId: null,
      facilityId: null,
      orgId: null,
    };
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
        meta: {
          ...req.ctx.meta,
          sessionId: req.auth.sessionId,
          facilityId: req.auth.facilityId,
          orgId: req.auth.orgId,
        },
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
  if (req.log) req.log.error({ err }, err?.message ?? 'Unhandled error');
  else logError(err, { method: req.method, path: req.path });
  return res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. The error has been logged.',
      ...(req.id ? { requestId: String(req.id) } : {}),
    },
  });
}

/**
 * Load (once per request) what the signed-in user may do at a facility.
 * @param {import('express').Request} req
 * @param {string} [facilityId] defaults to the session's facility
 */
export async function accessFor(req, facilityId = req.auth.facilityId) {
  req.accessCache ??= new Map();
  if (!req.accessCache.has(facilityId)) {
    req.accessCache.set(
      facilityId,
      await effectivePermissions(req.ctx, req.auth.userId, facilityId),
    );
  }
  return req.accessCache.get(facilityId);
}

/**
 * Require at least one of the given permissions. Must run after requireAuth.
 * @param {string | string[]} keys
 * @param {{ facilityParam?: string }} [opts] check against the facility in req.params[facilityParam]
 */
export function requirePermission(keys, { facilityParam } = {}) {
  const any = Array.isArray(keys) ? keys : [keys];
  return async (req, _res, next) => {
    try {
      const facilityId = facilityParam ? req.params[facilityParam] : req.auth.facilityId;
      const access = await accessFor(req, facilityId);
      if (!any.some((k) => access.permissions.has(k))) {
        await auditDenied(req, any, facilityId);
        return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to do this'));
      }
      req.access = access;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Refused requests go to the audit trail; a failure to record must not change the reply. */
async function auditDenied(req, permissions, facilityId) {
  try {
    await recordAudit(req.ctx, {
      action: 'security.permission_denied',
      entityType: 'route',
      outcome: 'denied',
      facilityId: req.auth.facilityId,
      metadata: {
        method: req.method,
        path: `${req.baseUrl}${req.route?.path ?? req.path}`,
        required: permissions,
        targetFacilityId: facilityId ?? null,
      },
    });
  } catch (err) {
    logError(err, { where: 'auditDenied' });
  }
}

/**
 * Run a change and write its audit entry in ONE transaction: both are saved or neither.
 * @template T
 * @param {import('express').Request} req
 * @param {(ctx: any) => Promise<T>} change does the work with the transactional context
 * @param {(result: T, ctx: any) => object | Promise<object> | null} describe the audit event
 * @returns {Promise<T>}
 */
export function audited(req, change, describe) {
  return req.ctx.db.transaction(async (trx) => {
    const ctx = withTrx(req.ctx, trx);
    const result = await change(ctx);
    const event = await describe(result, ctx);
    if (event) await recordAudit(ctx, event);
    return result;
  });
}

/** Wrap an async route handler so errors reach the error handler. */
export const handle = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
