import { describe, it, expect } from 'vitest';
import { loadConfig, ConfigError } from '../../server/src/config/index.js';

const SECRET_A = 'a'.repeat(40);
const SECRET_B = 'b'.repeat(40);
const KEY_32 = Buffer.alloc(32, 7).toString('base64');

const localPg = {
  APP_MODE: 'local',
  NODE_ENV: 'development',
  DB_CLIENT: 'pg',
  DATABASE_URL: 'postgres://u:p@localhost:5432/hms',
  FACILITY_CODE: 'KSM01',
};

function issuesOf(env) {
  try {
    loadConfig(env);
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return e.issues.join('\n');
  }
  throw new Error('expected ConfigError');
}

describe('config loader', () => {
  it('builds a frozen, typed config with defaults', () => {
    const c = loadConfig(localPg);
    expect(c.mode).toBe('local');
    expect(c.port).toBe(4000);
    expect(c.auth.accessTtl).toBe('15m');
    expect(c.sync.batchSize).toBe(500);
    expect(c.corsOrigins.length).toBeGreaterThan(0);
    expect(c.auth.totpIssuer).toBe(c.brand.productName);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.db.pool)).toBe(true);
  });

  it('has safe defaults for rate limits and log retention', () => {
    const c = loadConfig(localPg);
    expect(c.auth.rateLimit).toEqual({ windowMs: 60000, max: 300 });
    expect(c.auth.authRateLimit).toEqual({ windowMs: 900000, max: 30 });
    expect(c.logging.retentionDays).toBe(30);
    const custom = loadConfig({ ...localPg, AUTH_RATE_LIMIT_MAX: '10', LOG_RETENTION_DAYS: '90' });
    expect(custom.auth.authRateLimit.max).toBe(10);
    expect(custom.logging.retentionDays).toBe(90);
    expect(issuesOf({ ...localPg, LOG_RETENTION_DAYS: '0' })).toMatch(/LOG_RETENTION_DAYS/);
  });

  it('treats empty values as unset', () => {
    const c = loadConfig({ ...localPg, PORT: '', LOG_LEVEL: '  ' });
    expect(c.port).toBe(4000);
    expect(c.logging.level).toBe('info');
  });

  it('coerces numbers and booleans', () => {
    const c = loadConfig({ ...localPg, PORT: '8080', SMTP_SECURE: 'true' });
    expect(c.port).toBe(8080);
    expect(c.email.secure).toBe(true);
  });

  it('reports every invalid value at once', () => {
    const msg = issuesOf({ ...localPg, PORT: '99999', APP_MODE: 'moon', JWT_ACCESS_TTL: 'soon' });
    expect(msg).toMatch(/PORT/);
    expect(msg).toMatch(/APP_MODE/);
    expect(msg).toMatch(/JWT_ACCESS_TTL/);
  });

  it('requires DATABASE_URL for PostgreSQL', () => {
    expect(issuesOf({ ...localPg, DATABASE_URL: '' })).toMatch(/DATABASE_URL is required/);
  });

  it('only allows encrypted SQLite, and only in local mode', () => {
    expect(issuesOf({ ...localPg, DB_CLIENT: 'sqlite' })).toMatch(/SQLCIPHER_KEY/);
    expect(
      issuesOf({ APP_MODE: 'cloud', DB_CLIENT: 'sqlite', SQLCIPHER_KEY: 'x'.repeat(20) }),
    ).toMatch(/only allowed when APP_MODE=local/);
    const c = loadConfig({ ...localPg, DB_CLIENT: 'sqlite', SQLCIPHER_KEY: 'x'.repeat(20) });
    expect(c.db.sqlitePath).toMatch(/\.db$/);
  });

  it('requires a valid facility code on a local server', () => {
    expect(issuesOf({ ...localPg, FACILITY_CODE: 'kisumu hospital' })).toMatch(/FACILITY_CODE/);
  });

  it('enforces strong secrets, encryption key and TLS in production', () => {
    const msg = issuesOf({ ...localPg, NODE_ENV: 'production' });
    expect(msg).toMatch(/JWT_ACCESS_SECRET must be at least 32/);
    expect(msg).toMatch(/DATA_ENCRYPTION_KEY/);
    expect(msg).toMatch(/TLS_CERT_PATH/);
    expect(
      issuesOf({
        ...localPg,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: SECRET_A,
        JWT_REFRESH_SECRET: SECRET_A,
        DATA_ENCRYPTION_KEY: KEY_32,
        TLS_CERT_PATH: 'c',
        TLS_KEY_PATH: 'k',
      }),
    ).toMatch(/must be different/);

    const c = loadConfig({
      ...localPg,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: SECRET_A,
      JWT_REFRESH_SECRET: SECRET_B,
      DATA_ENCRYPTION_KEY: KEY_32,
      TLS_CERT_PATH: 'certs/server.crt',
      TLS_KEY_PATH: 'certs/server.key',
    });
    expect(c.isProduction).toBe(true);
  });

  it('cloud mode does not need a facility code', () => {
    const c = loadConfig({ APP_MODE: 'cloud', DATABASE_URL: 'postgres://x@y/z' });
    expect(c.mode).toBe('cloud');
  });

  it('requires all S3 settings when STORAGE_DRIVER=s3', () => {
    expect(issuesOf({ ...localPg, STORAGE_DRIVER: 's3' })).toMatch(/S3_BUCKET/);
  });

  it('never puts secret values in error messages', () => {
    const msg = issuesOf({
      ...localPg,
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'short-secret-value',
    });
    expect(msg).not.toContain('short-secret-value');
  });
});
