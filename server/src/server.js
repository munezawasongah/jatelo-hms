/**
 * Server entry point: `npm start` (from the repo root).
 *
 * Loads config, starts structured logging, connects to the database, checks migrations are
 * applied, then serves the API over HTTPS (facility LAN, when certificates exist) or HTTP
 * (development, or the cloud behind Railway's TLS). Shuts down gracefully: /health/ready
 * turns 503 first so load balancers stop sending traffic, open requests finish, then the
 * database closes.
 */
import { HybridLogicalClock } from '@jatelo-hms/shared/sync/hlc';
import { loadConfig, ConfigError } from './config/index.js';
import { createDb, assertConnection, migrationStatus } from './db/index.js';
import { createLogger, setLogger } from './core/log.js';
import { createApp } from './http/app.js';
import { createServer, TlsSetupError } from './tls/server.js';
import { lanAddresses } from './tls/certs.js';

const DRAIN_MS = 10_000;

async function main() {
  const config = loadConfig();
  const log = createLogger(config);
  setLogger(log);
  process.on('unhandledRejection', (err) => log.error({ err }, 'Unhandled promise rejection'));
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'Uncaught exception, stopping');
    log.flush?.();
    setTimeout(() => process.exit(1), 200).unref();
  });

  const db = createDb(config);
  await assertConnection(db);
  const { pending } = await migrationStatus(db);
  if (pending.length) {
    throw new Error(`${pending.length} database migration(s) pending. Run: npm run db:migrate`);
  }

  const nodeId = config.mode === 'cloud' ? 'CLOUD' : `${config.facility.code}-SRV`;
  const clock = new HybridLogicalClock({ nodeId, maxDriftMs: config.sync.hlcMaxDriftMs });
  const app = createApp({ config, db, clock, logger: log });
  const { server, protocol, tlsInfo, close } = createServer(app, config, log);
  const state = app.locals.state;
  state.tls = tlsInfo;
  // Slow or idle clients must not hold connections open forever.
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 65_000;

  server.listen(config.port, () => {
    const urls =
      config.mode === 'local'
        ? lanAddresses()
            .filter((ip) => !ip.includes(':'))
            .map((ip) => `${protocol}://${ip}:${config.port}`)
        : [config.publicBaseUrl];
    log.info(
      { port: config.port, protocol, db: config.db.client, urls },
      `${config.brand.productName} API started (${config.mode} mode, ${protocol.toUpperCase()})`,
    );
  });

  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    state.shuttingDown = true;
    log.info({ signal }, 'Shutting down: finishing open requests');
    close();
    server.close(async () => {
      await db.destroy();
      log.info('Stopped');
      log.flush?.();
      setTimeout(() => process.exit(0), 100).unref();
    });
    server.closeIdleConnections?.();
    setTimeout(() => {
      log.warn('Requests still open after 10 s, forcing exit');
      process.exit(1);
    }, DRAIN_MS).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((e) => {
  const known = e instanceof ConfigError || e instanceof TlsSetupError;
  process.stderr.write(`${known ? e.message : `Startup failed: ${e.message}`}\n`);
  process.exit(1);
});
