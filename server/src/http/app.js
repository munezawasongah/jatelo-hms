/**
 * Express application factory. The same app runs as the cloud server and the local
 * facility server; only configuration differs.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import { createTokenService } from '../core/tokens.js';
import { encryptionKeyFrom } from '../core/crypto.js';
import { createAuthService } from '../modules/auth/service.js';
import { authRoutes } from '../modules/auth/routes.js';
import { rbacRoutes } from '../modules/rbac/routes.js';
import { userRoutes } from '../modules/users/routes.js';
import { facilityRoutes } from '../modules/facilities/routes.js';
import { auditRoutes } from '../modules/audit/routes.js';
import { breakGlassRoutes } from '../modules/break-glass/routes.js';
import { writeContext, notFound, errorHandler } from './middleware.js';

/**
 * @param {{ config: any, db: import('knex').Knex, clock: any, now?: () => Date }} deps
 *   now: override the clock (tests only)
 */
export function createApp({ config, db, clock, now }) {
  const tokens = createTokenService(config);
  const auth = createAuthService({ config, tokens, encryptionKey: encryptionKeyFrom(config) });

  const app = express();
  app.disable('x-powered-by');
  // Railway (cloud) sits behind one reverse proxy; trust it for the real client IP.
  if (config.mode === 'cloud') app.set('trust proxy', 1);

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(writeContext({ db, clock, now }));

  app.use('/api/auth', authRoutes({ auth, config }));
  app.use('/api/users', userRoutes({ auth }));
  app.use('/api/facilities', facilityRoutes({ auth }));
  app.use('/api/audit', auditRoutes({ auth }));
  app.use('/api/break-glass', breakGlassRoutes({ auth }));
  app.use('/api', rbacRoutes({ auth }));

  app.use(notFound);
  app.use(errorHandler);

  app.locals.services = { auth, tokens };
  return app;
}
