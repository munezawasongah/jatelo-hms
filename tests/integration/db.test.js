/**
 * Database layer integration tests.
 *  - Encrypted SQLite: always runs.
 *  - PostgreSQL: runs when TEST_DATABASE_URL is set (environment or .env). Uses a throwaway DB.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import {
  createDb,
  migrateLatest,
  migrateRollback,
  migrationStatus,
  assertConnection,
  dialectOf,
} from '../../server/src/db/index.js';
import { createSyncedTable } from '../../server/src/db/schema-helpers.js';
import { SYNC_KINDS } from '../../shared/sync/kinds.js';
import { uuidv7 } from '../../shared/ids/uuidv7.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { testEnv } from '../helpers/env.js';

const SQLITE_KEY = 'test-key-' + 'x'.repeat(16);

/** Shared behaviour every supported database must pass. */
function contractTests(getDb) {
  const facilityId = uuidv7();
  const clock = new HybridLogicalClock({ nodeId: 'TEST01-D01' });

  it('connects', async () => {
    await expect(assertConnection(getDb())).resolves.toBeUndefined();
  });

  it('applies migrations and reports status', async () => {
    const db = getDb();
    await migrateLatest(db);
    const { pending, completed } = await migrationStatus(db);
    expect(pending).toEqual([]);
    expect(completed.length).toBeGreaterThan(0);
  });

  it('creates a synced APPEND table with all base columns', async () => {
    const db = getDb();
    await db.schema.dropTableIfExists('zz_test_vitals');
    await createSyncedTable(db, 'zz_test_vitals', { kind: SYNC_KINDS.APPEND }, (t) => {
      t.decimal('temperature_c', 4, 1);
    });
    const cols = Object.keys(await db('zz_test_vitals').columnInfo());
    for (const c of [
      'id',
      'facility_id',
      'created_at',
      'updated_at',
      'updated_by',
      'version',
      'hlc',
      'origin_device_id',
      'is_deleted',
      'deleted_at',
      'supersedes_id',
      'temperature_c',
    ]) {
      expect(cols).toContain(c);
    }
  });

  it('stores and reads back rows with client-generated ids and HLC stamps', async () => {
    const db = getDb();
    const original = {
      id: uuidv7(),
      facility_id: facilityId,
      hlc: clock.tick(),
      temperature_c: 38.4,
    };
    const correction = {
      id: uuidv7(),
      facility_id: facilityId,
      hlc: clock.tick(),
      temperature_c: 37.9,
      supersedes_id: original.id,
    };
    await db('zz_test_vitals').insert([original, correction]);
    const rows = await db('zz_test_vitals').where({ facility_id: facilityId }).orderBy('hlc');
    expect(rows.map((r) => r.id)).toEqual([original.id, correction.id]);
    expect(Number(rows[1].temperature_c)).toBe(37.9);
    expect(rows[1].supersedes_id).toBe(original.id);
    expect(Number(rows[0].version)).toBe(1);
    expect(Boolean(rows[0].is_deleted)).toBe(false);
  });

  it('rejects unknown sync kinds and bad table names', async () => {
    const db = getDb();
    await expect(createSyncedTable(db, 'zz_bad', { kind: 'nope' }, () => {})).rejects.toThrow(
      /Unknown sync kind/,
    );
    await expect(
      createSyncedTable(db, 'Bad-Name', { kind: SYNC_KINDS.LWW }, () => {}),
    ).rejects.toThrow(/Invalid table name/);
  });

  it('rolls back cleanly', async () => {
    const db = getDb();
    await db.schema.dropTableIfExists('zz_test_vitals');
    await migrateRollback(db, true);
    const { completed } = await migrationStatus(db);
    expect(completed).toEqual([]);
    await migrateLatest(db);
  });
}

describe('encrypted SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hms-db-'));
  const path = join(dir, 'facility.db');
  const config = (key = SQLITE_KEY) =>
    loadConfig({
      APP_MODE: 'local',
      FACILITY_CODE: 'TEST01',
      DB_CLIENT: 'sqlite',
      SQLITE_PATH: path,
      SQLCIPHER_KEY: key,
    });
  let db;

  beforeAll(() => {
    db = createDb(config());
  });
  afterAll(async () => {
    await db?.destroy();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it('reports its dialect', () => expect(dialectOf(db)).toBe('sqlite'));
  contractTests(() => db);

  it('enforces foreign keys', async () => {
    const [{ foreign_keys: fk }] = await db.raw('PRAGMA foreign_keys');
    expect(fk).toBe(1);
  });

  it('encrypts the file on disk', async () => {
    await db.destroy();
    db = null;
    const header = readFileSync(path).subarray(0, 16).toString('latin1');
    expect(header).not.toContain('SQLite format 3');
  });

  it('refuses to open with the wrong key', async () => {
    const wrong = createDb(config('wrong-key-' + 'y'.repeat(16)));
    await expect(assertConnection(wrong)).rejects.toThrow(/wrong SQLCIPHER_KEY/);
    await wrong.destroy();
    db = createDb(config());
    await expect(assertConnection(db)).resolves.toBeUndefined();
  });
});

const pgUrl = testEnv('TEST_DATABASE_URL');

describe.skipIf(!pgUrl)('PostgreSQL', () => {
  let db;
  beforeAll(() => {
    db = createDb(loadConfig({ APP_MODE: 'cloud', DB_CLIENT: 'pg', DATABASE_URL: pgUrl }));
  });
  afterAll(async () => {
    await db?.schema.dropTableIfExists('zz_test_vitals');
    await db?.destroy();
  });

  it('reports its dialect', () => expect(dialectOf(db)).toBe('postgres'));
  contractTests(() => db);

  it('runs every session in UTC and has the required extensions', async () => {
    const tz = await db.raw('SHOW TIME ZONE');
    expect(tz.rows[0].TimeZone).toBe('UTC');
    const ext = await db.raw(
      "SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto','pg_trgm') ORDER BY extname",
    );
    expect(ext.rows.map((r) => r.extname)).toEqual(['pg_trgm', 'pgcrypto']);
  });
});
