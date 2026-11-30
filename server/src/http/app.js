/**
 * Express application factory. The same app runs as the cloud server and the local
 * facility server; only configuration differs.
 *
 * Order matters:
 *   request id + request log → security headers → CORS → health (no auth, no limits)
 *   → no-store → body/cookies → write context → cross-site guard → rate limits → API routes
 *   → the built client app (client/dist), when present
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import { createTokenService } from '../core/tokens.js';
import { encryptionKeyFrom } from '../core/crypto.js';
import { createLogger, getLogger } from '../core/log.js';
import { createAuthService } from '../modules/auth/service.js';
import { authRoutes } from '../modules/auth/routes.js';
import { rbacRoutes } from '../modules/rbac/routes.js';
import { userRoutes } from '../modules/users/routes.js';
import { facilityRoutes } from '../modules/facilities/routes.js';
import { auditRoutes } from '../modules/audit/routes.js';
import { breakGlassRoutes } from '../modules/break-glass/routes.js';
import { recordAudit } from '../modules/audit/service.js';
import { writeContext, notFound, errorHandler } from './middleware.js';
import { healthRoutes } from './health.js';
import { clientApp, DEFAULT_CLIENT_DIR } from './client.js';
import {
  requestLogger,
  securityHeaders,
  corsPolicy,
  noStore,
  allowedOrigins,
  crossSiteGuard,
  createCsrf,
  apiRateLimit,
  authRateLimit,
} from './security.js';

/**
 * @param {{ config: any, db: import('knex').Knex, clock: any, now?: () => Date,
 *           logger?: import('pino').Logger, clientDir?: string }} deps
 *   now: override the clock (tests only); logger: defaults to the process logger;
 *   clientDir: the built client app (defaults to client/dist)
 */
export function createApp({ config, db, clock, now, logger, clientDir = DEFAULT_CLIENT_DIR }) {
  const log = logger ?? getLogger() ?? createLogger(config);
  const tokens = createTokenService(config);
  const auth = createAuthService({ config, tokens, encryptionKey: encryptionKeyFrom(config) });
  const csrf = createCsrf(config);
  /** Shared with server.js: shutdown flag and TLS certificate status for /health/ready. */
  const state = { shuttingDown: false, tls: null };

  const app = express();
  app.disable('x-powered-by');
  // Railway (cloud) sits behind one reverse proxy; trust it for the real client IP.
  if (config.mode === 'cloud') app.set('trust proxy', 1);

  app.use(requestLogger(log));
  app.use(securityHeaders(config));
  app.use(corsPolicy(config));
  app.use('/health', noStore, healthRoutes({ config, db, state }));

  app.use('/api', noStore);
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(writeContext({ db, clock, now }));
  app.use(
    '/api',
    crossSiteGuard(allowedOrigins(config), (req, reason) =>
      recordAudit(req.ctx, {
        action: 'security.cross_site_rejected',
        entityType: 'route',
        outcome: 'denied',
        reason,
        metadata: {
          method: req.method,
          path: req.originalUrl.split('?')[0],
          origin: req.get('origin') ?? null,
          secFetchSite: req.get('sec-fetch-site') ?? null,
        },
      }),
    ),
  );
  app.use(['/api/auth/login', '/api/auth/refresh'], authRateLimit(config));
  app.use('/api', apiRateLimit(config, tokens));

  app.use('/api/auth', authRoutes({ auth, config, csrf }));
  app.use('/api/users', userRoutes({ auth }));
  app.use('/api/facilities', facilityRoutes({ auth }));
  app.use('/api/audit', auditRoutes({ auth }));
  app.use('/api/break-glass', breakGlassRoutes({ auth }));
  app.use('/api', rbacRoutes({ auth }));

  const client = clientApp(clientDir);
  if (client) app.use(client);

  app.use(notFound);
  app.use(errorHandler);

  app.locals.services = { auth, tokens, csrf };
  app.locals.state = state;
  app.locals.logger = log;
  return app;
}
