/**
 * Roles & permissions through the real API: permission checks, facility scoping,
 * privilege-escalation guards, organisation isolation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest, migrateRollback } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/http/app.js';
import { createWriteContext } from '../../server/src/core/records.js';
import * as facilities from '../../server/src/modules/facilities/service.js';
import * as users from '../../server/src/modules/users/service.js';
import * as rbac from '../../server/src/modules/rbac/service.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { ALL_PERMISSIONS, SYSTEM_ROLES } from '../../shared/permissions/catalogue.js';
import { testEnv } from '../helpers/env.js';

const PW = 'Mvua ya Kisumu Leo 7';
const SYSTEM = { isSuperAdmin: true, permissions: new Set() };

function suite(makeDb, mode) {
  let db;
  let app;
  let ctx;
  let org;
  let facA;
  let facB;
  const u = {};
  const tok = {};
  const role = {};

  const login = async (username, facilityCode = 'RBA') => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username, password: PW, facilityCode });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.accessToken;
  };
  const as = (who) => ({
    get: (url) => request(app).get(url).set('authorization', `Bearer ${tok[who]}`),
    post: (url, body) =>
      request(app).post(url).set('authorization', `Bearer ${tok[who]}`).send(body),
    patch: (url, body) =>
      request(app).patch(url).set('authorization', `Bearer ${tok[who]}`).send(body),
    put: (url, body) => request(app).put(url).set('authorization', `Bearer ${tok[who]}`).send(body),
    del: (url) => request(app).delete(url).set('authorization', `Bearer ${tok[who]}`),
  });
  const mkUser = (orgId, username, fullName) =>
    users.createUser(ctx, {
      organizationId: orgId,
      username,
      fullName,
      password: PW,
      mustChangePassword: false,
    });

  beforeAll(async () => {
    db = await makeDb();
    const config = loadConfig({
      APP_MODE: mode,
      NODE_ENV: 'test',
      FACILITY_CODE: 'RBA',
      DB_CLIENT: mode === 'cloud' ? 'pg' : 'sqlite',
      DATABASE_URL: 'postgres://unused@x/y',
      SQLCIPHER_KEY: 'unused-key-1234567890',
      JWT_ACCESS_SECRET: 'r'.repeat(40),
    });
    const clock = new HybridLogicalClock({ nodeId: 'RBA-SRV' });
    ctx = createWriteContext({ db, clock });
    org = await facilities.createOrganization(ctx, { name: 'RBAC Org (TEST DATA)' });
    const fac = (code) =>
      facilities.createFacility(ctx, {
        organizationId: org.id,
        code,
        name: `Hospital ${code}`,
        kephLevel: 4,
        ownership: 'private',
        countyCode: '042',
      });
    facA = await fac('RBA');
    facB = await fac('RBB');
    for (const r of await rbac.listRoles(ctx, org.id)) role[r.code] = r;

    u.boss = await mkUser(org.id, 'boss', 'Big Boss');
    u.admin = await mkUser(org.id, 'facadmin', 'Facility Admin');
    u.nurse = await mkUser(org.id, 'nurse1', 'Nurse Atieno');
    u.temp = await mkUser(org.id, 'locum', 'Locum Doctor');
    await rbac.assignRole(ctx, org.id, SYSTEM, u.boss.id, { roleId: role.super_admin.id });
    await rbac.assignRole(ctx, org.id, SYSTEM, u.admin.id, {
      roleId: role.admin.id,
      facilityId: facA.id,
    });
    await rbac.assignRole(ctx, org.id, SYSTEM, u.nurse.id, { roleId: role.nurse.id });

    app = createApp({ config, db, clock });
    tok.boss = await login('boss');
    tok.admin = await login('facadmin');
    tok.nurse = await login('nurse1');
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('seeds the built-in roles; super admin has every permission', async () => {
    expect(Object.keys(role).sort()).toEqual(SYSTEM_ROLES.map((r) => r.code).sort());
    const me = await as('boss').get('/api/auth/me');
    expect(me.body.permissions).toHaveLength(ALL_PERMISSIONS.length);
    expect(me.body.roles).toEqual(['super_admin']);
  });

  it('nurses get nursing permissions and nothing administrative', async () => {
    const me = await as('nurse').get('/api/auth/me');
    expect(me.body.permissions).toContain('triage.record');
    expect(me.body.permissions).not.toContain('users.view');
    expect((await as('nurse').get('/api/users')).status).toBe(403);
    expect((await as('nurse').get('/api/roles')).status).toBe(403);
  });

  it('a facility admin can manage their facility only', async () => {
    const ok = await as('admin').post(`/api/facilities/${facA.id}/departments`, {
      code: 'OPD',
      name: 'Outpatient',
      type: 'clinical',
    });
    expect(ok.status).toBe(201);
    const other = await as('admin').post(`/api/facilities/${facB.id}/departments`, {
      code: 'OPD',
      name: 'Outpatient',
      type: 'clinical',
    });
    expect(other.status).toBe(403);
    const list = await as('admin').get(`/api/facilities/${facA.id}/departments`);
    expect(list.body.items.map((d) => d.code)).toEqual(['OPD']);
    const upd = await as('admin').patch(`/api/facilities/${facA.id}/departments/${ok.body.id}`, {
      version: 1,
      name: 'Outpatient Dept',
    });
    expect(upd.body).toMatchObject({ name: 'Outpatient Dept', version: 2 });
    // The department id is not reachable through another facility's URL.
    expect(
      (
        await as('boss').patch(`/api/facilities/${facB.id}/departments/${ok.body.id}`, {
          version: 2,
          name: 'x',
        })
      ).status,
    ).toBe(404);
  });

  it('registers and revokes devices through the API', async () => {
    const d = await as('admin').post(`/api/facilities/${facA.id}/devices`, {
      name: 'Triage PC',
      kind: 'workstation',
    });
    expect(d.body.deviceCode).toBe('D01');
    const rv = await as('admin').post(`/api/facilities/${facA.id}/devices/${d.body.id}/revoke`, {
      version: 1,
      reason: 'Moved to store',
    });
    expect(rv.body.status).toBe('revoked');
  });

  it('blocks privilege escalation', async () => {
    // facadmin holds users.manage but not payroll.run
    const tooMuch = await as('admin').post('/api/roles', {
      code: 'payroll_clerk',
      name: 'Payroll clerk',
      permissions: ['payroll.run'],
    });
    expect(tooMuch.status).toBe(403);
    const fine = await as('admin').post('/api/roles', {
      code: 'front_desk',
      name: 'Front desk',
      permissions: ['users.view', 'reports.moh'],
    });
    expect(fine.status).toBe(201);
    expect(fine.body.permissions).toEqual(['reports.moh', 'users.view']);

    expect(
      (await as('admin').post(`/api/users/${u.temp.id}/roles`, { roleId: role.super_admin.id }))
        .status,
    ).toBe(403);
    expect(
      (await as('admin').post(`/api/users/${u.temp.id}/roles`, { roleId: role.doctor.id })).status,
    ).toBe(403); // doctor has clinical perms admin lacks
    expect(
      (await as('admin').post(`/api/users/${u.temp.id}/roles`, { roleId: fine.body.id })).status,
    ).toBe(201);
    expect(
      (await as('admin').post(`/api/roles`, { code: 'super_admin', name: 'Fake super admin' }))
        .status,
    ).toBe(409);
  });

  it('protects the super-admin role and the last super admin', async () => {
    const sa = role.super_admin;
    expect(
      (await as('boss').put(`/api/roles/${sa.id}/permissions`, { version: 1, permissions: [] }))
        .body.error.code,
    ).toBe('ROLE_LOCKED');
    const list = await as('boss').get(`/api/users/${u.boss.id}/roles`);
    const assignment = list.body.assignments[0];
    expect(
      (await as('boss').del(`/api/users/${u.boss.id}/roles/${assignment.id}`)).body.error.code,
    ).toBe('LAST_SUPER_ADMIN');
    const boss = await users.getUser(ctx, u.boss.id);
    expect(
      (
        await as('boss').post(`/api/users/${u.boss.id}/status`, {
          version: boss.version,
          status: 'disabled',
        })
      ).body.error.code,
    ).toBe('LAST_SUPER_ADMIN');
    expect(
      (await as('boss').post(`/api/roles/${role.doctor.id}/active`, { version: 1, active: false }))
        .body.error.code,
    ).toBe('ROLE_LOCKED');
  });

  it('permission changes take effect immediately and removals sync as soft-deletes', async () => {
    const custom = await as('boss').post('/api/roles', {
      code: 'ward_clerk',
      name: 'Ward clerk',
      permissions: ['patients.view', 'users.view'],
    });
    await as('boss').post(`/api/users/${u.nurse.id}/roles`, { roleId: custom.body.id });
    expect((await as('nurse').get('/api/users')).status).toBe(200);

    const v = custom.body.version;
    const removed = await as('boss').put(`/api/roles/${custom.body.id}/permissions`, {
      version: v,
      permissions: ['patients.view'],
    });
    expect(removed.body.permissions).toEqual(['patients.view']);
    expect((await as('nurse').get('/api/users')).status).toBe(403);

    const stale = await as('boss').put(`/api/roles/${custom.body.id}/permissions`, {
      version: v,
      permissions: [],
    });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    await as('boss').put(`/api/roles/${custom.body.id}/permissions`, {
      version: removed.body.version,
      permissions: ['patients.view', 'users.view'],
    });
    const rows = await db('role_permissions').where({ role_id: custom.body.id });
    expect(rows).toHaveLength(2); // the users.view row was revived, not duplicated
  });

  it('time-limited and facility-limited assignments', async () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    const earlier = new Date(Date.now() - 7200_000).toISOString();
    await rbac.assignRole(ctx, org.id, SYSTEM, u.temp.id, {
      roleId: role.doctor.id,
      validFrom: earlier,
      validUntil: past,
    });
    await rbac.assignRole(ctx, org.id, SYSTEM, u.temp.id, {
      roleId: role.pharmacist.id,
      facilityId: facB.id,
    });
    const accA = await rbac.effectivePermissions(ctx, u.temp.id, facA.id);
    expect(accA.permissions.has('clinical.record')).toBe(false); // expired
    expect(accA.permissions.has('pharmacy.dispense')).toBe(false); // other facility only
    const accB = await rbac.effectivePermissions(ctx, u.temp.id, facB.id);
    expect(accB.permissions.has('pharmacy.dispense')).toBe(true);
  });

  it('isolates organisations', async () => {
    const org2 = await facilities.createOrganization(ctx, { name: 'Other Org (TEST DATA)' });
    await facilities.createFacility(ctx, {
      organizationId: org2.id,
      code: 'OTH',
      name: 'Other',
      kephLevel: 2,
      ownership: 'private',
      countyCode: '001',
    });
    const outsider = await mkUser(org2.id, 'outsider', 'Out Sider');
    const r2 = (await rbac.listRoles(ctx, org2.id)).find((r) => r.code === 'super_admin');
    await rbac.assignRole(ctx, org2.id, SYSTEM, outsider.id, { roleId: r2.id });
    tok.outsider = await login('outsider', 'OTH');
    expect((await as('outsider').get(`/api/users/${u.boss.id}`)).status).toBe(404);
    expect((await as('outsider').get(`/api/facilities/${facA.id}`)).status).toBe(404);
    const list = await as('outsider').get('/api/users');
    expect(list.body.users.map((x) => x.username)).toEqual(['outsider']);
  });

  it('lists and searches users with paging', async () => {
    const res = await as('boss').get('/api/users?q=nur&limit=10');
    expect(res.body.total).toBe(1);
    expect(res.body.users[0].username).toBe('nurse1');
    expect(res.body.users[0].passwordHash).toBeUndefined();
    const created = await as('boss').post('/api/users', {
      username: 'newdoc',
      fullName: 'New Doctor',
      password: 'Asubuhi Njema Sana 22',
    });
    expect(created.status).toBe(201);
    const reset = await as('boss').post(`/api/users/${created.body.id}/reset-password`, {
      version: created.body.version,
    });
    expect(reset.body.temporaryPassword).toMatch(/^[A-Z][a-z]{3}-\d{4}/);
  });
}

describe('RBAC — local server on encrypted SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hms-rbac-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  suite(async () => {
    const db = createDb(
      loadConfig({
        APP_MODE: 'local',
        FACILITY_CODE: 'RBA',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: join(dir, 'r.db'),
        SQLCIPHER_KEY: 'rbac-test-key-123456',
      }),
    );
    await migrateLatest(db);
    return db;
  }, 'local');
});

const pgUrl = testEnv('TEST_DATABASE_URL');

describe.skipIf(!pgUrl)('RBAC — cloud on PostgreSQL', () => {
  suite(async () => {
    const db = createDb(loadConfig({ APP_MODE: 'cloud', DB_CLIENT: 'pg', DATABASE_URL: pgUrl }));
    await migrateRollback(db, true);
    await migrateLatest(db);
    return db;
  }, 'cloud');
});
