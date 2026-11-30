/**
 * Facility setup + document numbering against real databases.
 * Encrypted SQLite always; PostgreSQL when TEST_DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest, migrateRollback } from '../../server/src/db/index.js';
import { createWriteContext } from '../../server/src/core/records.js';
import { nextDocNumber, currentSequence } from '../../server/src/core/numbering.js';
import * as svc from '../../server/src/modules/facilities/service.js';
import { DOC_TYPES } from '../../shared/numbering.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { testEnv } from '../helpers/env.js';

function suite(getDb) {
  let ctx;
  let org;
  let facility;

  beforeAll(async () => {
    ctx = createWriteContext({
      db: getDb(),
      clock: new HybridLogicalClock({ nodeId: 'TEST-SETUP' }),
      userId: null,
    });
    org = await svc.createOrganization(ctx, { name: 'Test Health Group (TEST DATA)' });
  });

  it('creates a facility with normalised fields and letterhead', async () => {
    facility = await svc.createFacility(ctx, {
      organizationId: org.id,
      code: 'tst01',
      name: 'Test Hospital (TEST DATA)',
      kephLevel: 4,
      ownership: 'private',
      countyCode: '042',
      phone: '0724 090 067',
      letterhead: { headerText: 'Test Hospital', color: '#112233' },
    });
    expect(facility).toMatchObject({
      code: 'TST01',
      kephLevel: 4,
      phone: '+254724090067',
      isActive: true,
      version: 1,
    });
    expect(facility.letterhead.color).toBe('#112233');
    expect(facility.hlc).toMatch(/TEST-SETUP$/);
    expect(await svc.getFacilityByCode(ctx, 'tst01')).toMatchObject({ id: facility.id });
  });

  it('refuses a duplicate facility code', async () => {
    await expect(
      svc.createFacility(ctx, {
        organizationId: org.id,
        code: 'TST01',
        name: 'Copy',
        kephLevel: 3,
        ownership: 'public',
        countyCode: '047',
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('rejects invalid input with field-level errors', async () => {
    await expect(
      svc.createFacility(ctx, { organizationId: org.id, code: '!' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      status: 422,
    });
  });

  it('updates with optimistic concurrency', async () => {
    const updated = await svc.updateFacility(ctx, facility.id, 1, {
      name: 'Test Hospital Renamed',
    });
    expect(updated).toMatchObject({ name: 'Test Hospital Renamed', version: 2, code: 'TST01' });
    expect(updated.hlc > facility.hlc).toBe(true);
    await expect(
      svc.updateFacility(ctx, facility.id, 1, { name: 'Stale edit' }),
    ).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });

  it('manages branches, departments (no loops) and service points', async () => {
    const branch = await svc.createBranch(ctx, facility.id, { code: 'main', name: 'Main Campus' });
    const opd = await svc.createDepartment(ctx, facility.id, {
      code: 'OPD',
      name: 'Outpatient',
      type: 'clinical',
      branchId: branch.id,
    });
    const peds = await svc.createDepartment(ctx, facility.id, {
      code: 'PEDS',
      name: 'Paediatrics OPD',
      type: 'clinical',
      parentId: opd.id,
    });
    await expect(
      svc.updateDepartment(ctx, opd.id, opd.version, { parentId: peds.id }),
    ).rejects.toMatchObject({ code: 'DEPT_CYCLE' });
    await expect(
      svc.createDepartment(ctx, facility.id, { code: 'OPD', name: 'Again', type: 'clinical' }),
    ).rejects.toMatchObject({ code: 'DUPLICATE' });

    const room = await svc.createServicePoint(ctx, facility.id, {
      departmentId: opd.id,
      code: 'CR1',
      name: 'Consultation Room 1',
      type: 'consultation',
    });
    expect(await svc.listServicePoints(ctx, facility.id, { departmentId: opd.id })).toHaveLength(1);

    await svc.setActive(ctx, 'service_points', room.id, room.version, false);
    expect(await svc.listServicePoints(ctx, facility.id)).toHaveLength(0);
    expect(await svc.listServicePoints(ctx, facility.id, { includeInactive: true })).toHaveLength(
      1,
    );
    expect((await svc.listDepartments(ctx, facility.id)).map((d) => d.code).sort()).toEqual([
      'OPD',
      'PEDS',
    ]);
  });

  it('registers devices with sequential codes that are never reused', async () => {
    const d1 = await svc.registerDevice(ctx, facility.id, { name: 'Server', kind: 'local_server' });
    const d2 = await svc.registerDevice(ctx, facility.id, {
      name: 'Reception PC',
      kind: 'workstation',
    });
    expect([d1.deviceCode, d2.deviceCode]).toEqual(['D01', 'D02']);
    await expect(svc.revokeDevice(ctx, d2.id, d2.version, 'x')).rejects.toMatchObject({
      code: 'REASON_REQUIRED',
    });
    await svc.revokeDevice(ctx, d2.id, d2.version, 'PC stolen from reception');
    const d3 = await svc.registerDevice(ctx, facility.id, {
      name: 'New reception PC',
      kind: 'workstation',
    });
    expect(d3.deviceCode).toBe('D03');
    expect((await svc.listDevices(ctx, facility.id)).map((d) => d.deviceCode)).toEqual([
      'D01',
      'D03',
    ]);
    expect(await svc.listDevices(ctx, facility.id, { includeRevoked: true })).toHaveLength(3);
  });

  it('issues gap-free, unique document numbers per device and type', async () => {
    const f = { id: facility.id, code: facility.code, timezone: facility.timezone };
    const date = new Date('2026-06-15T10:00:00Z');
    const issue = (deviceCode, docType) =>
      nextDocNumber(getDb(), { facility: f, deviceCode, docType, date });

    const results = await Promise.all(
      Array.from({ length: 40 }, () => issue('D01', DOC_TYPES.RECEIPT)),
    );
    const seqs = results.map((r) => r.sequence).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(new Set(results.map((r) => r.number)).size).toBe(40);

    expect((await issue('D03', DOC_TYPES.RECEIPT)).number).toBe('TST01-D03-RCT-26-000001');
    expect((await issue('D01', DOC_TYPES.INVOICE)).number).toBe('TST01-D01-INV-26-000001');
    const nextYear = await nextDocNumber(getDb(), {
      facility: f,
      deviceCode: 'D01',
      docType: DOC_TYPES.RECEIPT,
      date: new Date('2027-01-02T10:00:00Z'),
    });
    expect(nextYear.number).toBe('TST01-D01-RCT-27-000001');
    expect(
      await currentSequence(getDb(), {
        facilityId: facility.id,
        deviceCode: 'D01',
        docType: DOC_TYPES.RECEIPT,
        period: '2026',
      }),
    ).toBe(40);
  });
}

describe('facilities on encrypted SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hms-fac-'));
  let db;
  beforeAll(async () => {
    db = createDb(
      loadConfig({
        APP_MODE: 'local',
        FACILITY_CODE: 'TST01',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: join(dir, 'f.db'),
        SQLCIPHER_KEY: 'facility-test-key-123',
      }),
    );
    await migrateLatest(db);
  });
  afterAll(async () => {
    await db?.destroy();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  suite(() => db);
});

const pgUrl = testEnv('TEST_DATABASE_URL');

describe.skipIf(!pgUrl)('facilities on PostgreSQL', () => {
  let db;
  beforeAll(async () => {
    db = createDb(loadConfig({ APP_MODE: 'cloud', DB_CLIENT: 'pg', DATABASE_URL: pgUrl }));
    await migrateRollback(db, true);
    await migrateLatest(db);
  });
  afterAll(async () => {
    await migrateRollback(db, true);
    await db?.destroy();
  });
  suite(() => db);
});
