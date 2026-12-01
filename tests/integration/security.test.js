/**
 * Security middleware, logging, health endpoints and HTTPS (Step 1.7).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import https from 'node:https';
import { Writable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/src/config/index.js';
import { createDb, migrateLatest } from '../../server/src/db/index.js';
import { createApp } from '../../server/src/http/app.js';
import { createLogger } from '../../server/src/core/log.js';
import { createWriteContext } from '../../server/src/core/records.js';
import * as facilities from '../../server/src/modules/facilities/service.js';
import * as users from '../../server/src/modules/users/service.js';
import { createServer, TlsSetupError } from '../../server/src/tls/server.js';
import {
  createFacilityCa,
  issueServerCert,
  certInfo,
  signedBy,
} from '../../server/src/tls/certs.js';
import { HybridLogicalClock } from '../../shared/sync/hlc.js';

const PW = 'Mvua ya Kisumu Leo 7';
const ALLOWED = 'https://localhost:5173';
const EVIL = 'https://evil.example';

const dir = mkdtempSync(join(tmpdir(), 'hms-sec-'));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const env = (file, extra = {}) => ({
  APP_MODE: 'local',
  NODE_ENV: 'test',
  FACILITY_CODE: 'SEC01',
  DB_CLIENT: 'sqlite',
  SQLITE_PATH: join(dir, file),
  SQLCIPHER_KEY: 'security-test-key-123456',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  ...extra,
});

/** A captured log: every JSON line the logger writes. */
function capture() {
  const lines = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      for (const l of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(l));
      cb();
    },
  });
  return { lines, stream, text: () => lines.map((l) => JSON.stringify(l)).join('\n') };
}

async function setup(file, extra = {}, { logger } = {}) {
  const config = loadConfig(env(file, extra));
  const db = createDb(config);
  await migrateLatest(db);
  const clock = new HybridLogicalClock({ nodeId: 'SEC01-SRV' });
  const ctx = createWriteContext({ db, clock });
  const org = await facilities.createOrganization(ctx, { name: 'Security Org (TEST DATA)' });
  await facilities.createFacility(ctx, {
    organizationId: org.id,
    code: 'SEC01',
    name: 'Security Hospital',
    kephLevel: 3,
    ownership: 'private',
    countyCode: '042',
  });
  for (const username of ['alpha', 'beta']) {
    await users.createUser(ctx, {
      organizationId: org.id,
      username,
      fullName: `User ${username}`,
      password: PW,
      mustChangePassword: false,
    });
  }
  const app = createApp({ config, db, clock, logger });
  return { config, db, app };
}

const login = (app, username, password = PW) =>
  request(app).post('/api/auth/login').send({ username, password, facilityCode: 'SEC01' });
const cookieOf = (res, name) =>
  res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`))?.split(';')[0] ?? null;

describe('security middleware', () => {
  let app;
  let db;
  const log = capture();

  beforeAll(async () => {
    ({ app, db } = await setup(
      'main.db',
      {},
      { logger: createLogger(loadConfig(env('x.db')), { destination: log.stream, level: 'info' }) },
    ));
  });
  afterAll(() => db?.destroy());

  it('sends strict security headers and a request id', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain(ALLOWED);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=31536000/);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['cache-control']).toBe('no-store');

    const keep = await request(app).get('/health/live').set('x-request-id', 'client-req-0001');
    expect(keep.headers['x-request-id']).toBe('client-req-0001');
    const bad = await request(app).get('/health/live').set('x-request-id', 'bad id with spaces');
    expect(bad.headers['x-request-id']).not.toBe('bad id with spaces');

    const api = await request(app).get('/api/auth/me');
    expect(api.headers['cache-control']).toBe('no-store');
  });

  it('allows CORS only for configured origins, with credentials', async () => {
    const ok = await request(app)
      .options('/api/auth/login')
      .set('origin', ALLOWED)
      .set('access-control-request-method', 'POST')
      .set('access-control-request-headers', 'content-type,x-csrf-token');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(ALLOWED);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    expect(ok.headers['access-control-allow-headers']).toMatch(/X-CSRF-Token/i);

    const evil = await request(app)
      .options('/api/auth/login')
      .set('origin', EVIL)
      .set('access-control-request-method', 'POST');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses state-changing requests from other websites, and audits them', async () => {
    const evil = await login(app, 'alpha').set('origin', EVIL);
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('CROSS_SITE_REQUEST');
    const blind = await login(app, 'alpha').set('sec-fetch-site', 'cross-site');
    expect(blind.status).toBe(403);
    const audit = await db('audit_log').where({ action: 'security.cross_site_rejected' });
    expect(audit.map((a) => a.reason).sort()).toEqual(['cross_site_request', 'origin_not_allowed']);
    expect(
      JSON.parse(audit.find((a) => a.reason === 'origin_not_allowed').metadata_json),
    ).toMatchObject({ origin: EVIL, path: '/api/auth/login' });

    expect((await login(app, 'alpha').set('origin', ALLOWED)).status).toBe(200);
    expect((await login(app, 'alpha').set('sec-fetch-site', 'same-site')).status).toBe(200);
    // Reading is not affected.
    expect((await request(app).get('/health').set('origin', EVIL)).status).toBe(200);
  });

  it('protects the refresh cookie with a CSRF token', async () => {
    const res = await login(app, 'beta');
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rawCsrf = res.headers['set-cookie'].find((c) => c.startsWith('hms_csrf='));
    expect(rawCsrf).not.toMatch(/HttpOnly/i);
    expect(rawCsrf).toMatch(/SameSite=Strict/i);
    expect(rawCsrf).toMatch(/Path=\//);
    expect(cookieOf(res, 'hms_csrf')).toBe(`hms_csrf=${res.body.csrfToken}`);
    const rt = cookieOf(res, 'hms_rt');

    const none = await request(app).post('/api/auth/refresh').set('cookie', rt);
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe('CSRF_FAILED');
    const wrong = await request(app)
      .post('/api/auth/refresh')
      .set('cookie', rt)
      .set('x-csrf-token', 'x'.repeat(43));
    expect(wrong.status).toBe(403);
    const rejected = await db('audit_log').where({ action: 'security.csrf_rejected' });
    expect(rejected.map((a) => a.reason).sort()).toEqual([
      'csrf_token_mismatch',
      'csrf_token_missing',
    ]);

    // A refused attempt does not end the session: the real app can still refresh.
    const good = await request(app)
      .post('/api/auth/refresh')
      .set('cookie', rt)
      .set('x-csrf-token', res.body.csrfToken);
    expect(good.status).toBe(200);
    expect(good.body.csrfToken).not.toBe(res.body.csrfToken);

    const out = await request(app)
      .post('/api/auth/logout')
      .set('authorization', `Bearer ${good.body.accessToken}`);
    expect(out.status).toBe(204);
    const cleared = out.headers['set-cookie'].join(';');
    expect(cleared).toMatch(/hms_rt=;/);
    expect(cleared).toMatch(/hms_csrf=;/);
  });

  it('logs every request without secrets or query strings', async () => {
    const res = await login(app, 'alpha');
    await request(app)
      .get('/api/users?search=Atieno+Otieno')
      .set('authorization', `Bearer ${res.body.accessToken}`)
      .set('cookie', 'hms_rt=secret-cookie-value');
    await request(app).get('/health/ready');
    const text = log.text();
    expect(text).not.toContain(PW);
    expect(text).not.toContain(res.body.accessToken);
    expect(text).not.toContain('secret-cookie-value');
    expect(text).not.toContain('Atieno');
    const line = log.lines.find((l) => l.req?.path === '/api/users');
    expect(line).toMatchObject({ level: 'warn', res: { statusCode: 403 }, service: 'jatelo-hms' });
    expect(line.userId).toBeTruthy();
    expect(line.req.id).toBeTruthy();
    expect(log.lines.some((l) => l.req?.path?.startsWith('/health'))).toBe(false);
  });

  it('reports health and readiness', async () => {
    const h = await request(app).get('/health');
    expect(h.body).toMatchObject({ status: 'ok', mode: 'local', facilityCode: 'SEC01' });
    expect(h.body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(Math.abs(new Date(h.body.time) - Date.now())).toBeLessThan(5000);
    expect((await request(app).get('/health/live')).body).toEqual({ status: 'ok' });

    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
    expect(ready.body.checks.database.ok).toBe(true);
    expect(ready.body.checks.migrations).toEqual({ ok: true, pending: 0 });

    const state = app.locals.state;
    state.tls = () => ({ expiresAt: '2020-01-01T00:00:00.000Z', daysLeft: -5 });
    const expired = await request(app).get('/health/ready');
    expect(expired.status).toBe(503);
    expect(expired.body.checks.tls).toMatchObject({ ok: false, daysLeft: -5 });
    state.tls = () => ({ expiresAt: '2030-01-01T00:00:00.000Z', daysLeft: 12 });
    const soon = await request(app).get('/health/ready');
    expect(soon.status).toBe(200);
    expect(soon.body.checks.tls.warning).toMatch(/tls:init -- --renew/);
    state.tls = null;

    state.shuttingDown = true;
    const down = await request(app).get('/health/ready');
    expect(down.status).toBe(503);
    expect(down.body.status).toBe('shutting_down');
    state.shuttingDown = false;
  });
});

describe('rate limiting', () => {
  let app;
  let db;
  beforeAll(async () => {
    ({ app, db } = await setup('limits.db', {
      RATE_LIMIT_MAX: '6',
      AUTH_RATE_LIMIT_MAX: '3',
    }));
  });
  afterAll(() => db?.destroy());

  it('limits API calls per signed-in user, not per address', async () => {
    const tokens = {};
    for (const u of ['alpha', 'beta']) tokens[u] = (await login(app, u)).body.accessToken;
    const me = (who) =>
      request(app).get('/api/auth/me').set('authorization', `Bearer ${tokens[who]}`);
    const codes = [];
    for (let i = 0; i < 7; i += 1) codes.push((await me('alpha')).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 200, 429]);
    const last = await me('alpha');
    expect(last.body.error.code).toBe('RATE_LIMITED');
    expect(last.headers['ratelimit-policy']).toBeDefined();

    // Another user behind the same address has their own budget.
    expect((await me('beta')).status).toBe(200);
    // Anonymous requests from that address too, and health checks are never limited.
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    for (let i = 0; i < 20; i += 1) expect((await request(app).get('/health')).status).toBe(200);
  });

  it('does not count successful sign-ins, and stops repeated failures from one address', async () => {
    for (let i = 0; i < 4; i += 1) expect((await login(app, 'alpha')).status).toBe(200);
    for (let i = 0; i < 3; i += 1) expect((await login(app, `ghost${i}`)).status).toBe(401);
    const blocked = await login(app, 'ghost9');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_SIGN_IN_ATTEMPTS');
    expect(blocked.body.error.details.retryAfterSeconds).toBe(900);
    expect(blocked.headers.ratelimit).toBeDefined();
    // Even the right password waits until the window passes.
    expect((await login(app, 'beta')).status).toBe(429);
  });

  it('never counts an app opening without a session against the sign-in limit', async () => {
    const { app: fresh, db: freshDb } = await setup('limits2.db', { AUTH_RATE_LIMIT_MAX: '2' });
    try {
      for (let i = 0; i < 10; i += 1) {
        const r = await request(fresh).post('/api/auth/refresh');
        expect(r.status).toBe(401);
        expect(r.body.error.code).toBe('SESSION_EXPIRED');
      }
      expect((await login(fresh, 'alpha')).status).toBe(200);
      // A refresh with a (stolen or stale) cookie still counts.
      for (let i = 0; i < 2; i += 1) {
        await request(fresh).post('/api/auth/refresh').set('cookie', 'hms_rt=not-a-real-token');
      }
      expect(
        (await request(fresh).post('/api/auth/refresh').set('cookie', 'hms_rt=still-not-real'))
          .status,
      ).toBe(429);
    } finally {
      await freshDb.destroy();
    }
  });
});

describe('unexpected errors', () => {
  it('answer 500 with the request id, log the error, and fail readiness', async () => {
    const log = capture();
    const { app, db } = await setup(
      'broken.db',
      {},
      {
        logger: createLogger(loadConfig(env('y.db')), { destination: log.stream, level: 'info' }),
      },
    );
    await db.destroy();
    const res = await login(app, 'alpha');
    expect(res.status).toBe(500);
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    const line = log.lines.find((l) => l.err && l.level === 'error');
    expect(line.req?.id ?? line.reqId ?? res.headers['x-request-id']).toBeTruthy();
    expect(log.text()).not.toContain(PW);

    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.checks.database.ok).toBe(false);
    expect(ready.body.checks.migrations).toBeUndefined();
  });
});

describe('HTTPS on the LAN', () => {
  const certs = join(dir, 'certs');
  const paths = {
    TLS_CERT_PATH: join(certs, 'server.crt'),
    TLS_KEY_PATH: join(certs, 'server.key'),
    TLS_CA_PATH: join(certs, 'facility-ca.crt'),
  };
  let ca;

  const get = (port, caPem) =>
    new Promise((resolve, reject) => {
      const req = https.get(
        {
          host: '127.0.0.1',
          port,
          path: '/health/live',
          ca: caPem,
          servername: 'localhost',
          agent: false, // a fresh connection every time, so a reloaded certificate is seen
        },
        (res) => {
          const protocol = res.socket.getProtocol();
          const fingerprint = res.socket.getPeerCertificate().fingerprint256;
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode, body, protocol, fingerprint }));
        },
      );
      req.on('error', reject);
    });

  it('issues a facility CA and a server certificate for every LAN name', async () => {
    ca = await createFacilityCa({ facilityName: 'Security Hospital', facilityCode: 'SEC01' });
    const caInfo = certInfo(ca.certPem);
    expect(caInfo.isCa).toBe(true);
    expect(caInfo.daysLeft).toBeGreaterThan(3600);
    expect(caInfo.subject).toContain('Security Hospital Certificate Authority');
    const s = await issueServerCert({
      caCertPem: ca.certPem,
      caKeyPem: ca.keyPem,
      hosts: ['localhost', 'hms.clinic.local'],
      ips: ['127.0.0.1', '192.168.1.20'],
    });
    const info = certInfo(s.certPem);
    expect(info.isCa).toBe(false);
    expect(info.daysLeft).toBeGreaterThanOrEqual(729);
    expect(info.names).toEqual(
      expect.arrayContaining([
        'DNS:localhost',
        'DNS:hms.clinic.local',
        'IP Address:127.0.0.1',
        'IP Address:192.168.1.20',
      ]),
    );
    expect(signedBy(s.certPem, ca.certPem)).toBe(true);
    expect(s.chainPem.startsWith(s.certPem)).toBe(true);
    mkdirSync(certs, { recursive: true });
    writeFileSync(paths.TLS_CERT_PATH, s.chainPem);
    writeFileSync(paths.TLS_KEY_PATH, s.keyPem);
    writeFileSync(paths.TLS_CA_PATH, ca.certPem);
  });

  it('serves HTTPS (TLS 1.2+) trusted through the facility CA and reloads renewed certificates', async () => {
    const { app, db, config } = await setup('tls.db', {
      ...paths,
      NODE_ENV: 'production',
      DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
    });
    const silent = createLogger(config);
    const srv = createServer(app, config, silent, { watchIntervalMs: 50 });
    expect(srv.protocol).toBe('https');
    await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
    const { port } = srv.server.address();
    try {
      const first = await get(port, ca.certPem);
      expect(first.status).toBe(200);
      expect(['TLSv1.2', 'TLSv1.3']).toContain(first.protocol);
      await expect(get(port, undefined)).rejects.toThrow(
        /self[- ]signed|unable to verify|certificate/i,
      );

      const renewed = await issueServerCert({
        caCertPem: ca.certPem,
        caKeyPem: ca.keyPem,
        hosts: ['localhost'],
        ips: ['127.0.0.1'],
      });
      writeFileSync(paths.TLS_KEY_PATH, renewed.keyPem);
      writeFileSync(paths.TLS_CERT_PATH, renewed.chainPem);
      const want = certInfo(renewed.certPem).fingerprint;
      let seen = first.fingerprint;
      for (let i = 0; i < 60 && seen !== want; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        seen = (await get(port, ca.certPem)).fingerprint;
      }
      expect(seen).toBe(want);
      expect(srv.tlsInfo().fingerprint).toBe(want);
    } finally {
      srv.close();
      await new Promise((r) => srv.server.close(r));
      await db.destroy();
    }
  });

  it('refuses to start a production facility server without certificates', async () => {
    const config = loadConfig(
      env('none.db', {
        NODE_ENV: 'production',
        DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
        TLS_CERT_PATH: join(dir, 'missing.crt'),
        TLS_KEY_PATH: join(dir, 'missing.key'),
      }),
    );
    const silent = createLogger(config);
    expect(() => createServer(() => {}, config, silent)).toThrow(TlsSetupError);

    const dev = loadConfig(env('none.db', { NODE_ENV: 'development' }));
    const plain = createServer(
      () => {},
      { ...dev, tls: { certPath: join(dir, 'missing.crt'), keyPath: join(dir, 'missing.key') } },
      silent,
    );
    expect(plain.protocol).toBe('http');
    expect(plain.tlsInfo()).toBeNull();
    expect(readFileSync(paths.TLS_CA_PATH, 'utf8')).toContain('BEGIN CERTIFICATE');
  });
});
