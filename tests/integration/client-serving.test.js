/**
 * The server hosts the built client app on the LAN and publishes the sign-in policy the app
 * enforces offline.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/http/app.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';

const dir = mkdtempSync(join(tmpdir(), 'hms-client-'));
const dist = join(dir, 'dist');
let app;
let db;

beforeAll(async () => {
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title><div id="app"></div>');
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {})');
  writeFileSync(join(dist, 'manifest.webmanifest'), '{}');
  const config = loadConfig({
    APP_MODE: 'local',
    NODE_ENV: 'test',
    FACILITY_CODE: 'CLI01',
    DB_CLIENT: 'sqlite',
    SQLITE_PATH: join(dir, 'c.db'),
    SQLCIPHER_KEY: 'client-test-key-1234567',
    IDLE_LOCK_MINUTES: '7',
    OFFLINE_LOGIN_MAX_HOURS: '48',
  });
  db = createDb(config);
  await migrateLatest(db);
  app = createApp({
    config,
    db,
    clock: new HybridLogicalClock({ nodeId: 'CLI01-SRV' }),
    clientDir: dist,
  });
});
afterAll(async () => {
  await db?.destroy();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('client app hosting', () => {
  it('serves the app shell for any page path, never cached', async () => {
    for (const p of ['/', '/settings/security', '/anything/deep']) {
      const res = await request(app).get(p).set('accept', 'text/html');
      expect(res.status, p).toBe(200);
      expect(res.text).toContain('<div id="app">');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    }
  });

  it('caches hashed assets for a year and revalidates the service worker and manifest', async () => {
    const asset = await request(app).get('/assets/index-abc123.js');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await request(app).get('/sw.js')).headers['cache-control']).toBe('no-cache');
    expect((await request(app).get('/manifest.webmanifest')).headers['cache-control']).toBe(
      'no-cache',
    );
  });

  it('keeps API and health answers as JSON', async () => {
    const missing = await request(app).get('/api/nothing-here').set('accept', 'text/html');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('ROUTE_NOT_FOUND');
    expect((await request(app).get('/health')).body.status).toBe('ok');
  });

  it('publishes the sign-in policy in /health', async () => {
    const res = await request(app).get('/health');
    expect(res.body.policy).toEqual({
      idleLockMinutes: 7,
      offlineLoginMaxHours: 48,
      loginMaxAttempts: 5,
      loginLockoutMinutes: 15,
    });
  });
});
