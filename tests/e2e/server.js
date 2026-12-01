/**
 * Test server for the end-to-end suite: a fresh encrypted SQLite database with one
 * facility and known users, serving the built client app (client/dist) on port 4173.
 * Started by Playwright (playwright.config.js); everything is deleted when it stops.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest } from '../../server/src/db/index.js';
import { createWriteContext } from '../../server/src/core/records.js';
import { createApp } from '../../server/src/http/app.js';
import * as facilities from '../../server/src/modules/facilities/service.js';
import * as users from '../../server/src/modules/users/service.js';
import * as rbac from '../../server/src/modules/rbac/service.js';
import { E2E } from './fixtures.js';

const dir = mkdtempSync(join(tmpdir(), 'hms-e2e-'));
const config = loadConfig({
  APP_MODE: 'local',
  NODE_ENV: 'test',
  PORT: String(E2E.port),
  PUBLIC_BASE_URL: E2E.baseURL,
  CORS_ORIGINS: E2E.baseURL,
  FACILITY_CODE: E2E.facility.code,
  DB_CLIENT: 'sqlite',
  SQLITE_PATH: join(dir, 'e2e.db'),
  SQLCIPHER_KEY: 'end-to-end-test-key-12345',
  JWT_ACCESS_SECRET: 'e'.repeat(40),
  JWT_REFRESH_SECRET: 'f'.repeat(40),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
});

const db = createDb(config);
await migrateLatest(db);
const clock = new HybridLogicalClock({ nodeId: `${E2E.facility.code}-SRV` });
const ctx = createWriteContext({ db, clock });
const org = await facilities.createOrganization(ctx, { name: 'End-to-end Org (TEST DATA)' });
await facilities.createFacility(ctx, {
  organizationId: org.id,
  code: E2E.facility.code,
  name: E2E.facility.name,
  kephLevel: 4,
  ownership: 'private',
  countyCode: '042',
});
const roles = Object.fromEntries((await rbac.listRoles(ctx, org.id)).map((r) => [r.code, r]));
const SYSTEM = { isSuperAdmin: true, permissions: new Set() };
for (const u of Object.values(E2E.users)) {
  const created = await users.createUser(ctx, {
    organizationId: org.id,
    username: u.username,
    fullName: u.fullName,
    password: u.password,
    mustChangePassword: Boolean(u.mustChange),
  });
  await rbac.assignRole(ctx, org.id, SYSTEM, created.id, { roleId: roles[u.role].id });
}

const app = createApp({ config, db, clock });
const server = app.listen(E2E.port, () => {
  process.stdout.write(`e2e server ready on ${E2E.baseURL}\n`);
});

const stop = () =>
  server.close(async () => {
    await db.destroy();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    process.exit(0);
  });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
