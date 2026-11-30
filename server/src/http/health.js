/**
 * Health endpoints (no sign-in, not rate-limited, not request-logged):
 *
 *  GET /health        what this server is: product, version, mode, facility, server time and
 *                     the sign-in policy the app enforces offline (idle lock, offline login).
 *                     The app uses it to find the facility server on the LAN and to check
 *                     its own clock against the server's.
 *  GET /health/live   the process is running (liveness probe).
 *  GET /health/ready  ready for traffic: database reachable, no pending migrations, TLS
 *                     certificate valid, not shutting down. 503 otherwise (readiness probe,
 *                     Railway health check).
 */
import { readFileSync } from 'node:fs';
import { Router } from 'express';
import { migrationStatus } from '../db/index.js';

const VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version;
const DB_TIMEOUT_MS = 3000;
const MIGRATION_CACHE_MS = 30_000;
const TLS_WARN_DAYS = 30;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * @param {{ config: any, db: import('knex').Knex, state: { shuttingDown?: boolean,
 *           tls?: () => ({ expiresAt: string, daysLeft: number } | null) } }} deps
 */
export function healthRoutes({ config, db, state }) {
  const r = Router();
  const started = Date.now();
  let migrations = { at: 0, pending: null };

  r.get('/', (_req, res) =>
    res.json({
      status: state.shuttingDown ? 'shutting_down' : 'ok',
      product: config.brand.productName,
      version: VERSION,
      mode: config.mode,
      ...(config.mode === 'local' ? { facilityCode: config.facility.code } : {}),
      time: new Date().toISOString(),
      uptimeSeconds: Math.round((Date.now() - started) / 1000),
      // Rules the app enforces on its own, including while offline.
      policy: {
        idleLockMinutes: config.auth.idleLockMinutes,
        offlineLoginMaxHours: config.auth.offlineLoginMaxHours,
        loginMaxAttempts: config.auth.loginMaxAttempts,
        loginLockoutMinutes: config.auth.loginLockoutMinutes,
      },
    }),
  );

  r.get('/live', (_req, res) => res.json({ status: 'ok' }));

  r.get('/ready', async (_req, res) => {
    const checks = {};

    const t0 = performance.now();
    try {
      await withTimeout(db.raw('SELECT 1'), DB_TIMEOUT_MS, 'Database check');
      checks.database = { ok: true, latencyMs: Math.round(performance.now() - t0) };
    } catch (err) {
      checks.database = { ok: false, error: err.message };
    }

    if (checks.database.ok) {
      try {
        if (Date.now() - migrations.at > MIGRATION_CACHE_MS || migrations.pending === null) {
          const { pending } = await withTimeout(
            migrationStatus(db),
            DB_TIMEOUT_MS,
            'Migration check',
          );
          migrations = { at: Date.now(), pending: pending.length };
        }
        checks.migrations = { ok: migrations.pending === 0, pending: migrations.pending };
      } catch (err) {
        checks.migrations = { ok: false, error: err.message };
      }
    }

    const tls = state.tls?.();
    if (tls) {
      checks.tls = {
        ok: tls.daysLeft > 0,
        expiresAt: tls.expiresAt,
        daysLeft: tls.daysLeft,
        ...(tls.daysLeft <= TLS_WARN_DAYS
          ? { warning: 'Renew with: npm run tls:init -- --renew' }
          : {}),
      };
    }

    const ok = !state.shuttingDown && Object.values(checks).every((c) => c.ok);
    res.status(ok ? 200 : 503).json({
      status: state.shuttingDown ? 'shutting_down' : ok ? 'ready' : 'not_ready',
      time: new Date().toISOString(),
      checks,
    });
  });

  return r;
}
