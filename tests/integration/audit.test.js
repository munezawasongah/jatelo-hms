/**
 * Audit trail, access log and break-the-glass through the real API, on encrypted SQLite
 * (always) and PostgreSQL (when TEST_DATABASE_URL is set).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest, migrateRollback, dialectOf } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/http/app.js';
import { audited } from '../../server/src/http/middleware.js';
import { createWriteContext } from '../../server/src/core/records.js';
import * as facilities from '../../server/src/modules/facilities/service.js';
import * as users from '../../server/src/modules/users/service.js';
import * as rbac from '../../server/src/modules/rbac/service.js';
import { recordAudit, verifyChains } from '../../server/src/modules/audit/service.js';
import { activeBreakGlassGrant } from '../../server/src/modules/break-glass/service.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { uuidv7 } from '../../shared/ids/uuidv7.js';
import { testEnv } from '../helpers/env.js';

const PW = 'Mvua ya Kisumu Leo 7';
const SYSTEM = { isSuperAdmin: true, permissions: new Set() };
const REASON = 'Unconscious road-accident patient brought in by ambulance, no next of kin';

function suite(makeDb, mode) {
  let db;
  let app;
  let ctx;
  let org;
  let org2;
  let facA;
  let facB;
  const u = {};
  const tok = {};
  const patient = uuidv7();

  const login = async (username, facilityCode = 'AUA', password = PW) => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username, password, facilityCode });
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
  });
  const mkUser = (orgId, username, fullName) =>
    users.createUser(ctx, {
      organizationId: orgId,
      username,
      fullName,
      password: PW,
      mustChangePassword: false,
    });
  const entries = (where) => db('audit_log').where(where).orderBy('seq');

  beforeAll(async () => {
    db = await makeDb();
    const config = loadConfig({
      APP_MODE: mode,
      NODE_ENV: 'test',
      FACILITY_CODE: 'AUA',
      DB_CLIENT: mode === 'cloud' ? 'pg' : 'sqlite',
      DATABASE_URL: 'postgres://unused@x/y',
      SQLCIPHER_KEY: 'unused-key-1234567890',
      JWT_ACCESS_SECRET: 'a'.repeat(40),
    });
    const clock = new HybridLogicalClock({ nodeId: 'AUA-SRV' });
    ctx = createWriteContext({ db, clock });
    org = await facilities.createOrganization(ctx, { name: 'Audit Org (TEST DATA)' });
    org2 = await facilities.createOrganization(ctx, { name: 'Other Org (TEST DATA)' });
    const fac = (orgId, code) =>
      facilities.createFacility(ctx, {
        organizationId: orgId,
        code,
        name: `Hospital ${code}`,
        kephLevel: 4,
        ownership: 'private',
        countyCode: '042',
      });
    facA = await fac(org.id, 'AUA');
    facB = await fac(org.id, 'AUB');
    await fac(org2.id, 'AUZ');
    const role = {};
    for (const r of await rbac.listRoles(ctx, org.id)) role[r.code] = r;
    const role2 = (await rbac.listRoles(ctx, org2.id)).find((r) => r.code === 'super_admin');

    u.boss = await mkUser(org.id, 'boss', 'Big Boss');
    u.auditor = await mkUser(org.id, 'auditor', 'Facility Admin');
    u.nurse = await mkUser(org.id, 'nurse1', 'Nurse Atieno');
    u.nurse2 = await mkUser(org.id, 'nurse2', 'Nurse Achieng');
    u.clerk = await mkUser(org.id, 'clerk', 'Records Clerk');
    u.locum = await mkUser(org.id, 'locum', 'Locum Officer');
    u.other = await mkUser(org2.id, 'otherboss', 'Other Boss');
    await rbac.assignRole(ctx, org.id, SYSTEM, u.boss.id, { roleId: role.super_admin.id });
    await rbac.assignRole(ctx, org.id, SYSTEM, u.auditor.id, {
      roleId: role.admin.id,
      facilityId: facA.id,
    });
    for (const n of [u.nurse, u.nurse2]) {
      await rbac.assignRole(ctx, org.id, SYSTEM, n.id, { roleId: role.nurse.id });
    }
    await rbac.assignRole(ctx, org.id, SYSTEM, u.clerk.id, { roleId: role.records.id });
    await rbac.assignRole(ctx, org.id, SYSTEM, u.locum.id, { roleId: role.clinical_officer.id });
    await rbac.assignRole(ctx, org2.id, SYSTEM, u.other.id, { roleId: role2.id });

    app = createApp({ config, db, clock });
    tok.boss = await login('boss');
    tok.bossB = await login('boss', 'AUB');
    tok.auditor = await login('auditor');
    tok.nurse = await login('nurse1');
    tok.nurse2 = await login('nurse2');
    tok.clerk = await login('clerk');
    tok.locum = await login('locum');
    tok.other = await login('otherboss', 'AUZ');
  });

  afterAll(async () => {
    await db?.destroy();
  });

  // ---------------------------------------------------------------- audit trail

  it('audits every sign-in with its session, and failed sign-ins', async () => {
    const signIns = await entries({ action: 'auth.signed_in', actor_user_id: u.nurse.id });
    expect(signIns).toHaveLength(1);
    expect(signIns[0].session_id).toBeTruthy();
    expect(signIns[0].facility_id).toBe(facA.id);
    expect(signIns[0].organization_id).toBe(org.id);

    const bad = await request(app)
      .post('/api/auth/login')
      .send({ username: 'nurse1', password: 'wrong password here', facilityCode: 'AUA' });
    expect(bad.status).toBe(401);
    const [fail] = await entries({ action: 'auth.sign_in_failed', actor_user_id: u.nurse.id });
    expect(fail.outcome).toBe('failure');
    expect(fail.reason).toBe('bad_password');

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'ghost', password: 'whatever it is', facilityCode: 'AUA' });
    const [ghost] = await entries({ action: 'auth.sign_in_failed', actor_username: 'ghost' });
    expect(ghost.reason).toBe('unknown_user');
    expect(ghost.actor_user_id).toBeNull();
  });

  it('audits user changes with only the changed fields, never secrets', async () => {
    const created = await as('boss').post('/api/users', {
      username: 'newclerk',
      fullName: 'New Clerk',
      password: 'Asubuhi Njema Sana 22',
    });
    expect(created.status).toBe(201);
    const [c] = await entries({ action: 'user.created', entity_id: created.body.id });
    expect(c.actor_user_id).toBe(u.boss.id);
    expect(c.actor_username).toBe('boss');
    expect(JSON.parse(c.after_json).username).toBe('newclerk');
    expect(c.after_json).not.toContain('Asubuhi');

    const upd = await as('boss').patch(`/api/users/${created.body.id}`, {
      version: created.body.version,
      fullName: 'New Records Clerk',
    });
    expect(upd.status).toBe(200);
    const [e] = await entries({ action: 'user.updated', entity_id: created.body.id });
    expect(JSON.parse(e.before_json)).toEqual({ fullName: 'New Clerk' });
    expect(JSON.parse(e.after_json)).toEqual({ fullName: 'New Records Clerk' });

    const reset = await as('boss').post(`/api/users/${created.body.id}/reset-password`, {
      version: upd.body.version,
    });
    const [r] = await entries({ action: 'user.password_reset', entity_id: created.body.id });
    expect(JSON.stringify(r)).not.toContain(reset.body.temporaryPassword);

    const leaked = await db('audit_log')
      .where('after_json', 'like', `%${PW}%`)
      .orWhere('before_json', 'like', `%${PW}%`)
      .orWhere('metadata_json', 'like', `%${PW}%`)
      .count('* as n')
      .first();
    expect(Number(leaked.n)).toBe(0);
  });

  it('writes nothing when the change fails, and undoes the change if auditing fails', async () => {
    const before = Number((await db('audit_log').count('* as n').first()).n);
    const bad = await as('boss').patch(`/api/users/${u.clerk.id}`, {
      version: 99,
      fullName: 'X Y',
    });
    expect(bad.status).toBe(409);
    expect(Number((await db('audit_log').count('* as n').first()).n)).toBe(before);

    const req = { ctx: { ...ctx, meta: { facilityId: facA.id, orgId: org.id } } };
    await expect(
      audited(
        req,
        (t) =>
          facilities.createDepartment(t, facA.id, {
            code: 'ROLLB',
            name: 'Rollback Dept',
            type: 'support',
          }),
        () => {
          throw new Error('audit store unavailable');
        },
      ),
    ).rejects.toThrow('audit store unavailable');
    expect(await db('departments').where({ code: 'ROLLB' }).first()).toBeUndefined();
  });

  it('audits role permission changes with what was added and removed', async () => {
    const r = await as('boss').post('/api/roles', {
      code: 'triage_only',
      name: 'Triage only',
      permissions: ['triage.record'],
    });
    expect(r.status).toBe(201);
    const set = await as('boss').put(`/api/roles/${r.body.id}/permissions`, {
      version: r.body.version,
      permissions: ['patients.view', 'appointments.view'],
    });
    expect(set.status).toBe(200);
    const [e] = await entries({ action: 'role.permissions_changed', entity_id: r.body.id });
    expect(JSON.parse(e.metadata_json)).toMatchObject({
      added: ['appointments.view', 'patients.view'],
      removed: ['triage.record'],
    });
  });

  it('audits refused requests', async () => {
    expect((await as('nurse').get('/api/users')).status).toBe(403);
    const [e] = await entries({ action: 'security.permission_denied', actor_user_id: u.nurse.id });
    expect(e.outcome).toBe('denied');
    expect(JSON.parse(e.metadata_json)).toMatchObject({
      method: 'GET',
      path: '/api/users/',
      required: ['users.view'],
    });
  });

  it('lets auditors search the trail, limited to their facilities and organisation', async () => {
    const dept = await as('bossB').post(`/api/facilities/${facB.id}/departments`, {
      code: 'BDEPT',
      name: 'B Department',
      type: 'clinical',
    });
    expect(dept.status).toBe(201);

    const forBoss = await as('boss').get(`/api/audit?entityId=${dept.body.id}`);
    expect(forBoss.status).toBe(200);
    expect(forBoss.body.entries.map((x) => x.action)).toEqual(['department.created']);
    expect(forBoss.body.entries[0].facilityCode).toBe('AUB');

    const forAuditor = await as('auditor').get(`/api/audit?entityId=${dept.body.id}`);
    expect(forAuditor.status).toBe(200);
    expect(forAuditor.body.total).toBe(0);

    const auth = await as('auditor').get('/api/audit?action=auth.&limit=500');
    expect(auth.body.entries.length).toBeGreaterThan(0);
    expect(auth.body.entries.every((x) => x.action.startsWith('auth.'))).toBe(true);
    expect(auth.body.entries.every((x) => x.facilityId === facA.id)).toBe(true);

    const other = await as('other').get('/api/audit?limit=500');
    expect(other.status).toBe(200);
    expect(other.body.entries.every((x) => x.organizationId === org2.id)).toBe(true);

    expect((await as('nurse').get('/api/audit')).status).toBe(403);
    expect((await as('boss').get('/api/audit?limit=0')).status).toBe(422);
    expect((await as('boss').get('/api/audit/not-a-uuid')).status).toBe(404);

    // Looking at the audit trail is itself logged.
    const seen = await db('access_log').where({ user_id: u.auditor.id, entity_type: 'audit_log' });
    expect(seen.length).toBeGreaterThan(0);
  });

  it('shows one entry with its integrity check', async () => {
    const [e] = await entries({ action: 'user.created', actor_user_id: u.boss.id });
    const res = await as('boss').get(`/api/audit/${e.id}`);
    expect(res.status).toBe(200);
    expect(res.body.integrity).toEqual({ hashValid: true, linkValid: true });
    expect(res.body.after.username).toBe('newclerk');
  });

  it('keeps audit and access records append-only in the database', async () => {
    const [e] = await entries({ organization_id: org.id });
    await expect(db('audit_log').where({ id: e.id }).update({ reason: 'x' })).rejects.toThrow(
      /append-only/,
    );
    await expect(db('audit_log').where({ id: e.id }).del()).rejects.toThrow(/append-only/);
    const [a] = await db('access_log').limit(1);
    await expect(db('access_log').where({ id: a.id }).del()).rejects.toThrow(/append-only/);
    if (dialectOf(db) === 'postgres') {
      await expect(db.raw('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
    }
  });

  it('detects altered, deleted and truncated entries', async () => {
    const ok = await as('boss').get('/api/audit/verify');
    expect(ok.status).toBe(200);
    expect(ok.body.intact).toBe(true);
    expect(ok.body.entries).toBeGreaterThan(10);

    const chainId = `${org.id}/AUA-SRV`;
    const chain = await entries({ chain_id: chainId });
    const victim = chain[3];
    const last = chain[chain.length - 1];

    // Simulate someone with direct database access bypassing the triggers.
    const pg = dialectOf(db) === 'postgres';
    const unlock = async () => {
      if (pg) await db.raw('ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only');
      else {
        await db.raw('DROP TRIGGER audit_log_no_update');
        await db.raw('DROP TRIGGER audit_log_no_delete');
      }
    };
    const relock = async () => {
      if (pg) await db.raw('ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only');
      else {
        for (const op of ['UPDATE', 'DELETE']) {
          await db.raw(`CREATE TRIGGER audit_log_no_${op.toLowerCase()} BEFORE ${op} ON audit_log
            BEGIN SELECT RAISE(ABORT, 'audit records are append-only and cannot be changed or deleted'); END`);
        }
      }
    };

    await unlock();
    try {
      await db('audit_log').where({ id: victim.id }).update({ actor_username: 'someone_else' });
      let v = await verifyChains(ctx, org.id);
      let c = v.chains.find((x) => x.chainId === chainId);
      expect(c.intact).toBe(false);
      expect(c.problems[0]).toMatchObject({ seq: Number(victim.seq), problem: 'altered' });
      await db('audit_log')
        .where({ id: victim.id })
        .update({ actor_username: victim.actor_username });

      await db('audit_log').where({ id: victim.id }).del();
      v = await verifyChains(ctx, org.id);
      c = v.chains.find((x) => x.chainId === chainId);
      expect(c.problems.map((p) => p.problem)).toContain('missing');
      await db('audit_log').insert(victim);

      await db('audit_log').where({ id: last.id }).del();
      v = await verifyChains(ctx, org.id);
      c = v.chains.find((x) => x.chainId === chainId);
      expect(c.problems.map((p) => p.problem)).toEqual(['truncated']);
      await db('audit_log').insert(last);
    } finally {
      await relock();
    }
    const again = await verifyChains(ctx, org.id);
    expect(again.intact).toBe(true);
    const [check] = await entries({ action: 'audit.verified', actor_user_id: u.boss.id });
    expect(JSON.parse(check.metadata_json).intact).toBe(true);
  });

  it('serialises concurrent writers into one unbroken chain', async () => {
    const t = { ...ctx, meta: { facilityId: facA.id, orgId: org.id } };
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        recordAudit(t, { action: 'test.concurrent', entityId: `${i}` }),
      ),
    );
    const v = await verifyChains(ctx, org.id);
    expect(v.intact).toBe(true);
    const seqs = (await entries({ chain_id: `${org.id}/AUA-SRV` })).map((r) => Number(r.seq));
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  // ---------------------------------------------------------------- access log

  it('records prints and exports reported by the client', async () => {
    const res = await as('clerk').post('/api/audit/access', {
      action: 'print',
      entityType: 'receipt',
      entityId: 'r-1',
      documentNumber: 'AUA-D01-RCT-26-000001',
      format: 'paper',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ userId: u.clerk.id, action: 'print', facilityId: facA.id });
    expect(
      (await as('clerk').post('/api/audit/access', { action: 'delete', entityType: 'receipt' }))
        .status,
    ).toBe(422);
    const list = await as('boss').get(`/api/audit/access?userId=${u.clerk.id}`);
    expect(list.body.entries[0]).toMatchObject({
      documentNumber: 'AUA-D01-RCT-26-000001',
      username: 'clerk',
    });
  });

  // ---------------------------------------------------------------- break the glass

  it('refuses emergency access without permission, a proper reason or the right password', async () => {
    const start = (who, body) => as(who).post('/api/break-glass', body);
    const good = {
      patientId: patient,
      reasonCode: 'unconscious_patient',
      reason: REASON,
      password: PW,
    };
    expect((await start('clerk', good)).status).toBe(403);
    expect((await start('nurse', { ...good, reason: 'emergency' })).status).toBe(422);
    expect((await start('nurse', { ...good, reasonCode: 'curiosity' })).status).toBe(422);
    expect((await start('nurse', { ...good, durationMinutes: 600 })).status).toBe(422);

    const wrong = await start('nurse', { ...good, password: 'not my password' });
    expect(wrong.status).toBe(401);
    const [denied] = await entries({ action: 'break_glass.denied', actor_user_id: u.nurse.id });
    expect(denied.patient_id).toBe(patient);
    const user = await db('users').where({ id: u.nurse.id }).first('failed_attempts');
    expect(Number(user.failed_attempts)).toBeGreaterThan(0);
  });

  it('locks the account after repeated wrong passwords at the emergency prompt', async () => {
    const body = {
      patientId: uuidv7(),
      reasonCode: 'other',
      reason: REASON,
      password: 'nope nope nope',
    };
    const codes = [];
    for (let i = 0; i < 5; i += 1)
      codes.push((await as('locum').post('/api/break-glass', body)).status);
    expect(codes).toEqual([401, 401, 401, 401, 423]);
    expect(
      await entries({ action: 'auth.account_locked', actor_user_id: u.locum.id }),
    ).toHaveLength(1);
  });

  let grant;
  it('grants time-limited emergency access and links what was opened to it', async () => {
    const res = await as('nurse').post('/api/break-glass', {
      patientId: patient,
      reasonCode: 'unconscious_patient',
      reason: REASON,
      password: PW,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    grant = res.body;
    expect(grant).toMatchObject({ status: 'active', reviewStatus: 'pending', userId: u.nurse.id });
    const minutes = (new Date(grant.expiresAt) - new Date(grant.startedAt)) / 60000;
    expect(minutes).toBe(60);

    const dup = await as('nurse').post('/api/break-glass', {
      patientId: patient,
      reasonCode: 'unconscious_patient',
      reason: REASON,
      password: PW,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.id).toBe(grant.id);

    const mine = await as('nurse').get('/api/break-glass/active');
    expect(mine.body.grants.map((g) => g.id)).toEqual([grant.id]);

    const view = await as('nurse').post('/api/audit/access', {
      action: 'view',
      entityType: 'patient_chart',
      entityId: patient,
      patientId: patient,
    });
    expect(view.body.breakGlassId).toBe(grant.id);
    const [started] = await entries({ action: 'break_glass.started', entity_id: grant.id });
    expect(started.break_glass_id).toBe(grant.id);
    expect(started.reason).toBe(REASON);

    const active = await activeBreakGlassGrant(ctx, { userId: u.nurse.id, patientId: patient });
    expect(active.id).toBe(grant.id);
    const later = { ...ctx, now: () => new Date(Date.now() + 61 * 60_000) };
    expect(
      await activeBreakGlassGrant(later, { userId: u.nurse.id, patientId: patient }),
    ).toBeNull();
  });

  it('shows the grant with its access log to the owner and reviewers only', async () => {
    const own = await as('nurse').get(`/api/break-glass/${grant.id}`);
    expect(own.status).toBe(200);
    expect(own.body.accessLog.map((a) => a.entityType)).toEqual(['patient_chart']);
    expect(own.body.auditTrail.map((a) => a.action)).toEqual(['break_glass.started']);
    expect((await as('auditor').get(`/api/break-glass/${grant.id}`)).status).toBe(200);
    expect((await as('nurse2').get(`/api/break-glass/${grant.id}`)).status).toBe(404);
    expect((await as('other').get(`/api/break-glass/${grant.id}`)).status).toBe(404);
  });

  it('requires an independent, written review', async () => {
    const list = await as('auditor').get('/api/break-glass');
    expect(list.status).toBe(200);
    expect(list.body.pending).toBeGreaterThanOrEqual(1);
    expect(list.body.grants.map((g) => g.id)).toContain(grant.id);
    expect((await as('nurse').get('/api/break-glass')).status).toBe(403);

    // Nobody reviews their own emergency access.
    const own = await as('boss').post('/api/break-glass', {
      patientId: uuidv7(),
      reasonCode: 'life_threatening',
      reason: REASON,
      password: PW,
    });
    expect(own.status).toBe(201);
    const self = await as('boss').post(`/api/break-glass/${own.body.id}/review`, {
      version: own.body.version,
      outcome: 'justified',
      notes: 'Looks fine to me, honestly.',
    });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_REVIEW');

    const short = await as('auditor').post(`/api/break-glass/${grant.id}/review`, {
      version: grant.version,
      outcome: 'unjustified',
      notes: 'no',
    });
    expect(short.status).toBe(422);

    const rev = await as('auditor').post(`/api/break-glass/${grant.id}/review`, {
      version: grant.version,
      outcome: 'unjustified',
      notes: 'Patient was not under this nurse’s care; access not clinically needed.',
    });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(rev.body).toMatchObject({
      reviewStatus: 'unjustified',
      status: 'revoked',
      reviewedBy: u.auditor.id,
      reviewerName: 'Facility Admin',
    });
    expect(await activeBreakGlassGrant(ctx, { userId: u.nurse.id, patientId: patient })).toBeNull();

    const again = await as('boss').post(`/api/break-glass/${grant.id}/review`, {
      version: rev.body.version,
      outcome: 'justified',
      notes: 'Second opinion after the fact.',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_REVIEWED');

    const [e] = await entries({ action: 'break_glass.reviewed', entity_id: grant.id });
    expect(JSON.parse(e.after_json)).toEqual({
      reviewStatus: 'unjustified',
      endReason: 'revoked_on_review',
    });
  });

  it('lets the clinician end emergency access early', async () => {
    const res = await as('nurse2').post('/api/break-glass', {
      patientId: patient,
      reasonCode: 'emergency_treatment',
      reason: REASON,
      password: PW,
      durationMinutes: 15,
    });
    expect(res.status).toBe(201);
    expect(
      (await as('nurse').post(`/api/break-glass/${res.body.id}/end`, { version: 1 })).status,
    ).toBe(403);
    const end = await as('nurse2').post(`/api/break-glass/${res.body.id}/end`, {
      version: res.body.version,
    });
    expect(end.status).toBe(200);
    expect(end.body).toMatchObject({ status: 'ended', endReason: 'ended_by_user' });
    expect(
      (
        await as('nurse2').post(`/api/break-glass/${res.body.id}/end`, {
          version: end.body.version,
        })
      ).status,
    ).toBe(422);
    expect(await entries({ action: 'break_glass.ended', entity_id: res.body.id })).toHaveLength(1);
  });

  it('leaves every chain intact after all of the above', async () => {
    const v = await verifyChains(ctx);
    expect(v.intact).toBe(true);
    expect(v.chains.map((c) => c.chainId)).toEqual(
      expect.arrayContaining([`${org.id}/AUA-SRV`, `${org2.id}/AUA-SRV`]),
    );
  });
}

describe('Audit trail & break-the-glass — local server on encrypted SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hms-audit-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  suite(async () => {
    const db = createDb(
      loadConfig({
        APP_MODE: 'local',
        FACILITY_CODE: 'AUA',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: join(dir, 'a.db'),
        SQLCIPHER_KEY: 'audit-test-key-123456',
      }),
    );
    await migrateLatest(db);
    return db;
  }, 'local');
});

const pgUrl = testEnv('TEST_DATABASE_URL');

describe.skipIf(!pgUrl)('Audit trail & break-the-glass — cloud on PostgreSQL', () => {
  suite(async () => {
    const db = createDb(loadConfig({ APP_MODE: 'cloud', DB_CLIENT: 'pg', DATABASE_URL: pgUrl }));
    await migrateRollback(db, true);
    await migrateLatest(db);
    return db;
  }, 'cloud');
});
