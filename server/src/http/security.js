/**
 * Security middleware: request IDs and request logs, security headers (helmet), CORS,
 * cross-site request checks, CSRF protection for the refresh cookie, and rate limiting.
 */
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import helmet from 'helmet';
import cors from 'cors';
import { pinoHttp } from 'pino-http';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { uuidv7 } from '@jatelo-hms/shared/ids';
import { AppError } from '../core/errors.js';

export const REQUEST_ID_HEADER = 'x-request-id';
export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_COOKIE = 'hms_csrf';
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// ------------------------------------------------------------------ request log

/**
 * Gives every request an id (kept from a well-formed incoming X-Request-Id, otherwise new),
 * returns it in the X-Request-Id header, and logs one line per request when it finishes.
 * Query strings are never logged: they can carry patient search terms.
 */
export function requestLogger(logger) {
  return pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers[REQUEST_ID_HEADER];
      const id = typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : uuidv7();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    autoLogging: { ignore: (req) => req.url.startsWith('/health') },
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    customSuccessMessage: (req, res, ms) =>
      `${req.method} ${req.url.split('?')[0]} ${res.statusCode} ${Math.round(ms)}ms`,
    customErrorMessage: (req, res) => `${req.method} ${req.url.split('?')[0]} ${res.statusCode}`,
    customProps: (req) =>
      req.auth ? { userId: req.auth.userId, facilityId: req.auth.facilityId } : {},
    serializers: {
      req: (req) => ({
        id: req.id,
        method: req.method,
        path: String(req.url).split('?')[0],
        ip: req.remoteAddress,
        deviceId: req.headers?.['x-device-id'],
      }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  });
}

// ------------------------------------------------------------------ origins & headers

/** Browser origins allowed to call the API: CORS_ORIGINS plus this server's own URL. */
export function allowedOrigins(config) {
  const set = new Set(config.corsOrigins.map((o) => o.replace(/\/+$/, '')));
  set.add(new URL(config.publicBaseUrl).origin);
  return set;
}

/**
 * helmet with a strict Content-Security-Policy that also suits the client app this server
 * will serve on the LAN. HSTS only when this node is reached over HTTPS.
 */
export function securityHeaders(config) {
  const https = config.publicBaseUrl.startsWith('https://');
  const connect = new Set(["'self'", ...allowedOrigins(config)]);
  if (config.sync.cloudUrl) connect.add(new URL(config.sync.cloudUrl).origin);
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: [...connect],
        fontSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        manifestSrc: ["'self'"],
        mediaSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'"],
        workerSrc: ["'self'", 'blob:'],
        ...(https ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    strictTransportSecurity: https ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
  });
}

/** API answers carry patient data: browsers and proxies must never store them. */
export function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}

/** CORS for the allowed origins only, with credentials (the refresh cookie). */
export function corsPolicy(config) {
  const allowed = allowedOrigins(config);
  return cors({
    origin: (origin, cb) => cb(null, !origin || allowed.has(origin) ? origin || false : false),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'X-Device-Id',
      'X-Facility-Code',
      'X-Request-Id',
      'X-CSRF-Token',
    ],
    exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    maxAge: 600,
  });
}

/**
 * Refuse state-changing requests sent by a browser from another site.
 * Requests without an Origin header (the desktop app, scripts, servers) are not affected.
 * @param {Set<string>} allowed
 * @param {(req: any, reason: string) => Promise<void> | void} [onReject] e.g. audit it
 */
export function crossSiteGuard(allowed, onReject) {
  return async (req, _res, next) => {
    if (!UNSAFE.has(req.method)) return next();
    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    let reason = null;
    if (origin && !allowed.has(origin)) reason = 'origin_not_allowed';
    else if (site === 'cross-site' && !origin) reason = 'cross_site_request';
    if (!reason) return next();
    try {
      await onReject?.(req, reason);
    } catch {
      // never let the audit write change the answer
    }
    next(new AppError(403, 'CROSS_SITE_REQUEST', 'This request came from another website'));
  };
}

// ------------------------------------------------------------------ CSRF for the refresh cookie

/**
 * Signed double-submit token bound to the refresh token: HMAC(key, refreshToken).
 * It is returned in the sign-in / refresh JSON and in a readable cookie (so the app can find
 * it again after a page reload), and must come back in the X-CSRF-Token header on
 * /api/auth/refresh. Another site can neither read it nor compute it.
 */
export function createCsrf(config) {
  const secret =
    config.auth.refreshSecret ||
    config.auth.accessSecret ||
    config.auth.dataEncryptionKey ||
    randomBytes(32).toString('base64');
  const key = Buffer.from(hkdfSync('sha256', secret, 'jatelo-hms', 'refresh-csrf-v1', 32));
  const tokenFor = (refreshToken) =>
    createHmac('sha256', key).update(String(refreshToken)).digest('base64url');
  return {
    tokenFor,
    /** True when `provided` is the token for this refresh token. */
    verify(refreshToken, provided) {
      if (!refreshToken || typeof provided !== 'string' || !provided) return false;
      const a = Buffer.from(tokenFor(refreshToken));
      const b = Buffer.from(provided);
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
}

// ------------------------------------------------------------------ rate limiting

function limitHandler(code, message) {
  return (req, res, _next, options) => {
    const retryAfterSeconds = Math.ceil(options.windowMs / 1000);
    req.log?.warn({ rateLimit: code, key: req.rateLimitKey }, 'rate limit reached');
    res
      .status(options.statusCode)
      .json({ error: { code, message, details: { retryAfterSeconds } } });
  };
}

/**
 * General API limit: RATE_LIMIT_MAX requests per RATE_LIMIT_WINDOW_MS, counted per signed-in
 * user (so many staff behind one hospital internet address share nothing), or per IP
 * address when there is no valid access token. Sign-in and refresh are counted separately.
 */
export function apiRateLimit(config, tokens) {
  return rateLimit({
    windowMs: config.auth.rateLimit.windowMs,
    limit: config.auth.rateLimit.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // Sign-in and refresh have their own limit (authRateLimit).
    skip: (req) => /^\/api\/auth\/(login|refresh)(\/|$)/.test(req.originalUrl.split('?')[0]),
    async keyGenerator(req) {
      const h = req.get('authorization');
      if (h?.startsWith('Bearer ')) {
        try {
          const p = await tokens.verifyAccess(h.slice(7));
          return (req.rateLimitKey = `user:${p.sub}`);
        } catch {
          // fall through to the IP address
        }
      }
      return (req.rateLimitKey = `ip:${ipKeyGenerator(req.ip ?? '')}`);
    },
    handler: limitHandler('RATE_LIMITED', 'Too many requests. Please slow down and try again.'),
  });
}

/**
 * Sign-in limit: AUTH_RATE_LIMIT_MAX failed sign-in or refresh attempts per IP address per
 * AUTH_RATE_LIMIT_WINDOW_MS. Successful attempts, and refreshes without a refresh cookie, are
 * not counted. Complements the per-account
 * lockout by stopping one address from guessing across many accounts.
 */
export function authRateLimit(config) {
  return rateLimit({
    windowMs: config.auth.authRateLimit.windowMs,
    limit: config.auth.authRateLimit.max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    // An app opening without a saved session asks to refresh without a cookie. That is not
    // a guess at anything, so it must never use up the sign-in budget of a shared network.
    skip: (req) => req.originalUrl.startsWith('/api/auth/refresh') && !req.cookies?.hms_rt,
    keyGenerator: (req) => (req.rateLimitKey = `auth-ip:${ipKeyGenerator(req.ip ?? '')}`),
    handler: limitHandler(
      'TOO_MANY_SIGN_IN_ATTEMPTS',
      'Too many failed sign-in attempts from this network. Please wait and try again.',
    ),
  });
}
