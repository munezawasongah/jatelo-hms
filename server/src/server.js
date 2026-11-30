/**
 * Server entry point: `npm start` (from the repo root).
 * Loads config, connects to the database, checks migrations are applied, starts HTTP.
 * HTTPS on the LAN, structured logging, security headers and health endpoints are added
 * in the security-middleware step.
 */
import { HybridLogicalClock } from '@jatelo-hms/shared/sync/hlc';
import { loadConfig, ConfigError } from './config/index.js';
import { createDb, assertConnection, migrationStatus } from './db/index.js';
import { createApp } from './http/app.js';

const out = (s) => process.stdout.write(`${s}\n`);

async function main() {
  const config = loadConfig();
  const db = createDb(config);
  await assertConnection(db);

  const { pending } = await migrationStatus(db);
  if (pending.length) {
    throw new Error(`${pending.length} database migration(s) pending. Run: npm run db:migrate`);
  }

  const nodeId = config.mode === 'cloud' ? 'CLOUD' : `${config.facility.code}-SRV`;
  const clock = new HybridLogicalClock({ nodeId, maxDriftMs: config.sync.hlcMaxDriftMs });
  const app = createApp({ config, db, clock });

  const server = app.listen(config.port, () => {
    out(
      `${config.brand.productName} API (${config.mode} mode, ${config.db.client}) on port ${config.port}`,
    );
  });

  const shutdown = async (signal) => {
    out(`${signal} received, shutting down…`);
    server.close(async () => {
      await db.destroy();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  process.stderr.write(
    `${e instanceof ConfigError ? e.message : `Startup failed: ${e.message}`}\n`,
  );
  process.exit(1);
});
