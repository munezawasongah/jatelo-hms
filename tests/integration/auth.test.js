/**
 * End-to-end authentication through the real HTTP API (supertest) on encrypted SQLite,
 * and on PostgreSQL when TEST_DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authenticator } from 'otplib';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest, migrateRollback } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/http/app.js';
import { createWriteContext } from '../../server/src/core/records.js';
import * as facilities from '../../server/src/modules/facilities/service.js';
import * as users from '../../server/src/modules/users/service.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';
import { testEnv } from '../helpers/env.js';

const PW1 = 'Temporary-Pass-4821';
const PW2 = 'Mvua ya Kisumu Leo 7';

function cookieFrom(res) {
  const raw = res.headers['set-cookie']?.find((c) => c.startsWith('hms_rt='));
  return raw ? raw.split(';')[0] : null;
}

function suite(makeDb, mode) {
  let db;
  let app;
  let ctx;
  let facility;
  let device;
  let user;
  let t = Date.parse('2026-11-30T09:00:00.000Z');
  const now = () => new Date(t);
  const advance = (ms) => (t += ms);
  const fc = (r) => (mode === 'cloud' ? r.set('x-facility-code', 'AUTH1') : r);
  const loginBody = (username, password) => ({
    username,
    password,
    ...(mode === 'cloud' ? { facilityCode: 'AUTH1' } : {}),
  });

  beforeAll(async () => {
    db = await makeDb();
    const config = loadConfig({
      APP_MODE: mode,
      NODE_ENV: 'test',
      FACILITY_CODE: 'AUTH1',
      DB_CLIENT: mode === 'cloud' ? 'pg' : 'sqlite',
      DATABASE_URL: 'postgres://unused@x/y',
      SQLCIPHER_KEY: 'unused-key-1234567890',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      LOGIN_MAX_ATTEMPTS: '3',
      LOGIN_LOCKOUT_MINUTES: '15',
    });
    const clock = new HybridLogicalClock({ nodeId: 'AUTH1-SRV', now: () => t });
    ctx = createWriteContext({ db, clock, now });
    const org = await facilities.createOrganization(ctx, { name: 'Auth Test Org (TEST DATA)' });
    facility = await facilities.createFacility(ctx, {
      organizationId: org.id,
      code: 'AUTH1',
      name: 'Auth Test Hospital',
      kephLevel: 3,
      ownership: 'private',
      countyCode: '042',
    });
    device = await facilities.registerDevice(ctx, facility.id, {
      name: 'Reception',
      kind: 'workstation',
    });
    user = await users.createUser(ctx, {
      organizationId: org.id,
      username: 'akinyi',
      fullName: 'Akinyi Ochieng',
      password: PW1,
    });
    app = createApp({ config, db, clock, now });
  });

  afterAll(async () => {
    await db?.destroy();
  });

  let access;
  let cookie;
  let csrf;

  it('rejects unknown users and wrong passwords with the same message', async () => {
    const a = await fc(request(app).post('/api/auth/login')).send(
      loginBody('nobody', 'whatever-pass'),
    );
    const b = await fc(request(app).post('/api/auth/login')).send(
      loginBody('akinyi', 'wrong-password'),
    );
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error).toEqual(b.body.error);
  });

  it('signs in, sets an httpOnly refresh cookie and forces a password change', async () => {
    const res = await fc(request(app).post('/api/auth/login')).send(loginBody('AKINYI', PW1));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mustChangePassword: true, facility: { code: 'AUTH1' } });
    expect(res.body.refreshToken).toBeUndefined();
    expect(res.body.user.passwordHash).toBeUndefined();
    const raw = res.headers['set-cookie'].find((c) => c.startsWith('hms_rt='));
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Strict/i);
    expect(raw).toMatch(/Path=\/api\/auth/);
    access = res.body.accessToken;
    cookie = cookieFrom(res);
    csrf = res.body.csrfToken;

    const me = await request(app).get('/api/auth/me').set('authorization', `Bearer ${access}`);
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('akinyi');

    const blocked = await request(app)
      .post('/api/auth/pin')
      .set('authorization', `Bearer ${access}`)
      .send({ password: PW1, pin: '4826' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('enforces the password policy and history on change', async () => {
    const change = (newPassword, currentPassword = PW1) =>
      request(app)
        .post('/api/auth/password')
        .set('authorization', `Bearer ${access}`)
        .send({ currentPassword, newPassword });
    expect((await change('akinyi-password-x')).body.error.code).toBe('VALIDATION_FAILED');
    expect((await change('Password2026!')).body.error.code).toBe('VALIDATION_FAILED');
    expect((await change(PW2, 'not-my-password')).status).toBe(401);
    const ok = await change(PW2);
    expect(ok.status).toBe(200);
    expect(ok.body.user.mustChangePassword).toBe(false);
    access = ok.body.accessToken;
    const again = await request(app)
      .post('/api/auth/password')
      .set('authorization', `Bearer ${access}`)
      .send({ currentPassword: PW2, newPassword: PW1 });
    expect(again.body.error.details[0].message).toMatch(/last 5 passwords/);
  });

  it('rotates refresh tokens and kills the session when an old one is replayed', async () => {
    const refresh = (c, token) =>
      request(app).post('/api/auth/refresh').set('cookie', c).set('x-csrf-token', token);
    const r1 = await refresh(cookie, csrf);
    expect(r1.status).toBe(200);
    const cookie2 = cookieFrom(r1);
    expect(cookie2).not.toBe(cookie);
    expect(r1.body.csrfToken).not.toBe(csrf);

    const replay = await refresh(cookie, csrf);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('SESSION_REVOKED');

    // The thief's replay ended the whole session, including the newest token.
    expect((await refresh(cookie2, r1.body.csrfToken)).status).toBe(401);
    expect(
      (await request(app).get('/api/auth/me').set('authorization', `Bearer ${r1.body.accessToken}`))
        .status,
    ).toBe(401);
  });

  it('logs out immediately', async () => {
    const res = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    const tok = res.body.accessToken;
    expect(
      (await request(app).post('/api/auth/logout').set('authorization', `Bearer ${tok}`)).status,
    ).toBe(204);
    const after = await request(app).get('/api/auth/me').set('authorization', `Bearer ${tok}`);
    expect(after.body.error.code).toBe('SESSION_REVOKED');
  });

  it('issues access tokens that verify and carry the session', async () => {
    const res = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    const claims = await app.locals.services.tokens.verifyAccess(res.body.accessToken);
    expect(claims).toMatchObject({
      sub: user.id,
      fac: facility.id,
      sid: res.body.sessionId,
      pwc: false,
    });
    expect(res.body.expiresIn).toBe(900);
    access = res.body.accessToken;
  });

  it('sets up two-factor sign-in, blocks code replay and accepts a recovery code once', async () => {
    const setup = await request(app)
      .post('/api/auth/mfa/setup')
      .set('authorization', `Bearer ${access}`);
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const secret = setup.body.secret;
    const codeAt = () => authenticator.clone({ epoch: t }).generate(secret);

    const confirm = await request(app)
      .post('/api/auth/mfa/confirm')
      .set('authorization', `Bearer ${access}`)
      .send({ code: codeAt() });
    expect(confirm.status).toBe(200);
    expect(confirm.body.recoveryCodes).toHaveLength(10);
    const recovery = confirm.body.recoveryCodes[0];

    const step1 = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    expect(step1.body).toMatchObject({ mfaRequired: true });
    expect(step1.body.accessToken).toBeUndefined();

    // Same 30-second window as the confirm: that code was already used.
    const replay = await request(app)
      .post('/api/auth/login/mfa')
      .send({ mfaToken: step1.body.mfaToken, code: codeAt() });
    expect(replay.body.error.code).toBe('MFA_INVALID');

    advance(30_000);
    const ok = await request(app)
      .post('/api/auth/login/mfa')
      .send({ mfaToken: step1.body.mfaToken, code: codeAt() });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();

    const s2 = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    const r1 = await request(app)
      .post('/api/auth/login/mfa')
      .send({ mfaToken: s2.body.mfaToken, recoveryCode: recovery });
    expect(r1.status).toBe(200);
    const s3 = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    const r2 = await request(app)
      .post('/api/auth/login/mfa')
      .send({ mfaToken: s3.body.mfaToken, recoveryCode: recovery });
    expect(r2.status).toBe(401);

    advance(30_000);
    const off = await request(app)
      .post('/api/auth/mfa/disable')
      .set('authorization', `Bearer ${ok.body.accessToken}`)
      .send({ password: PW2, code: codeAt() });
    expect(off.status).toBe(200);
    access = ok.body.accessToken;
  });

  it('PIN quick-switch works only on a device with a recent full sign-in', async () => {
    const weak = await request(app)
      .post('/api/auth/pin')
      .set('authorization', `Bearer ${access}`)
      .send({ password: PW2, pin: '1234' });
    expect(weak.body.error.code).toBe('PIN_TOO_SIMPLE');
    expect(
      (
        await request(app)
          .post('/api/auth/pin')
          .set('authorization', `Bearer ${access}`)
          .send({ password: PW2, pin: '4826' })
      ).status,
    ).toBe(200);

    const noDevice = await fc(request(app).post('/api/auth/login/pin')).send({
      username: 'akinyi',
      pin: '4826',
    });
    expect(noDevice.body.error.code).toBe('DEVICE_REQUIRED');

    const noRecent = await fc(request(app).post('/api/auth/login/pin'))
      .set('x-device-id', device.id)
      .send({ username: 'akinyi', pin: '4826' });
    expect(noRecent.body.error.code).toBe('PIN_INVALID');

    const full = await fc(request(app).post('/api/auth/login'))
      .set('x-device-id', device.id)
      .send(loginBody('akinyi', PW2));
    expect(full.status).toBe(200);
    const pin = await fc(request(app).post('/api/auth/login/pin'))
      .set('x-device-id', device.id)
      .send({ username: 'akinyi', pin: '4826' });
    expect(pin.status).toBe(200);
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('authorization', `Bearer ${pin.body.accessToken}`)
      ).body.session.authMethod,
    ).toBe('pin');

    advance(13 * 3600_000); // beyond the 12-hour window
    const stale = await fc(request(app).post('/api/auth/login/pin'))
      .set('x-device-id', device.id)
      .send({ username: 'akinyi', pin: '4826' });
    expect(stale.status).toBe(401);
  });

  it('refuses revoked devices', async () => {
    const d = await facilities.registerDevice(ctx, facility.id, {
      name: 'Old PC',
      kind: 'workstation',
    });
    await facilities.revokeDevice(ctx, d.id, d.version, 'Replaced with new PC');
    const res = await fc(request(app).post('/api/auth/login'))
      .set('x-device-id', d.id)
      .send(loginBody('akinyi', PW2));
    expect(res.body.error.code).toBe('DEVICE_REVOKED');
  });

  it('locks the account after repeated failures', async () => {
    for (let i = 0; i < 2; i += 1) {
      expect(
        (await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', 'bad-password-x')))
          .status,
      ).toBe(401);
    }
    const third = await fc(request(app).post('/api/auth/login')).send(
      loginBody('akinyi', 'bad-password-x'),
    );
    expect(third.status).toBe(423);
    const correct = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    expect(correct.body.error.code).toBe('ACCOUNT_LOCKED');
    advance(16 * 60_000);
    expect(
      (await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2))).status,
    ).toBe(200);
  });

  it('suspending a user ends their sessions at once', async () => {
    const res = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    const u = await users.getUser(ctx, user.id);
    await users.setUserStatus(ctx, user.id, u.version, 'suspended');
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('authorization', `Bearer ${res.body.accessToken}`)
      ).status,
    ).toBe(401);
    const again = await fc(request(app).post('/api/auth/login')).send(loginBody('akinyi', PW2));
    expect(again.body.error.code).toBe('ACCOUNT_INACTIVE');

    const u2 = await users.getUser(ctx, user.id);
    await users.setUserStatus(ctx, user.id, u2.version, 'active');
    const reset = await users.adminResetPassword(
      ctx,
      user.id,
      (await users.getUser(ctx, user.id)).version,
    );
    const withTemp = await fc(request(app).post('/api/auth/login')).send(
      loginBody('akinyi', reset.temporaryPassword),
    );
    expect(withTemp.body.mustChangePassword).toBe(true);
  });

  it('records every attempt and returns clean JSON errors', async () => {
    const n = await db('login_attempts').count('* as n').first();
    expect(Number(n.n)).toBeGreaterThan(10);
    const bad = await request(app)
      .post('/api/auth/login')
      .set('content-type', 'application/json')
      .send('{oops');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('BAD_JSON');
    expect((await request(app).get('/api/nothing')).body.error.code).toBe('ROUTE_NOT_FOUND');
  });
}

describe('auth API — local server on encrypted SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hms-auth-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  suite(async () => {
    const db = createDb(
      loadConfig({
        APP_MODE: 'local',
        FACILITY_CODE: 'AUTH1',
        DB_CLIENT: 'sqlite',
        SQLITE_PATH: join(dir, 'a.db'),
        SQLCIPHER_KEY: 'auth-test-key-123456',
      }),
    );
    await migrateLatest(db);
    return db;
  }, 'local');
});

const pgUrl = testEnv('TEST_DATABASE_URL');

describe.skipIf(!pgUrl)('auth API — cloud on PostgreSQL', () => {
  suite(async () => {
    const db = createDb(loadConfig({ APP_MODE: 'cloud', DB_CLIENT: 'pg', DATABASE_URL: pgUrl }));
    await migrateRollback(db, true);
    await migrateLatest(db);
    return db;
  }, 'cloud');
});
