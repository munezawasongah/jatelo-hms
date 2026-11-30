/**
 * Configuration loader.
 *
 * Reads environment variables (from the real environment, plus the repo-root .env file if
 * present), validates every value, applies cross-field rules for each deployment mode, and
 * returns ONE frozen, typed config object. The server refuses to start on invalid config
 * and lists every problem at once (never the secret values themselves).
 */
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import brand from '@jatelo-hms/shared/brand';
import { DEFAULT_MAX_DRIFT_MS } from '@jatelo-hms/shared/sync/hlc';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export class ConfigError extends Error {
  /** @param {string[]} issues */
  constructor(issues) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

const str = (def = '') => z.string().trim().default(def);
const int = (def, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(def);
const bool = (def) =>
  z
    .enum(['true', 'false', '1', '0', 'yes', 'no'])
    .default(def ? 'true' : 'false')
    .transform((v) => v === 'true' || v === '1' || v === 'yes');
const duration = (def) =>
  z
    .string()
    .trim()
    .regex(/^\d+[smhd]$/, 'must look like 15m, 1h or 7d')
    .default(def);

const EnvSchema = z.object({
  APP_MODE: z.enum(['cloud', 'local']).default('local'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000, 1, 65535),
  PUBLIC_BASE_URL: z.url().default('https://localhost:4000'),
  CORS_ORIGINS: str('https://localhost:5173,https://localhost:4000'),

  DB_CLIENT: z.enum(['pg', 'sqlite']).default('pg'),
  DATABASE_URL: str(),
  DB_POOL_MIN: int(2, 0, 100),
  DB_POOL_MAX: int(20, 1, 500),
  DB_SSL: z.enum(['require', 'disable']).default('disable'),
  SQLITE_PATH: str(`./data/${brand.productSlug}.db`),
  SQLCIPHER_KEY: str(),

  FACILITY_CODE: str(),
  FACILITY_ID: str(),
  NODE_DEVICE_ID: str(),

  JWT_ACCESS_SECRET: str(),
  JWT_REFRESH_SECRET: str(),
  JWT_ACCESS_TTL: duration('15m'),
  JWT_REFRESH_TTL: duration('7d'),
  DATA_ENCRYPTION_KEY: str(),
  TOTP_ISSUER: str(),
  OFFLINE_LOGIN_MAX_HOURS: int(72, 1, 24 * 30),
  IDLE_LOCK_MINUTES: int(10, 1, 240),
  LOGIN_MAX_ATTEMPTS: int(5, 1, 50),
  LOGIN_LOCKOUT_MINUTES: int(15, 1, 1440),
  RATE_LIMIT_WINDOW_MS: int(60000, 1000),
  RATE_LIMIT_MAX: int(300, 1),
  AUTH_RATE_LIMIT_WINDOW_MS: int(900000, 1000),
  AUTH_RATE_LIMIT_MAX: int(30, 1),

  TLS_CERT_PATH: str(),
  TLS_KEY_PATH: str(),
  TLS_CA_PATH: str(),

  CLOUD_SYNC_URL: str(),
  SYNC_DEVICE_TOKEN: str(),
  SYNC_INTERVAL_SECONDS: int(30, 5, 3600),
  SYNC_BATCH_SIZE: int(500, 10, 10000),
  HLC_MAX_DRIFT_MS: int(DEFAULT_MAX_DRIFT_MS, 1000),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_PATH: str('./storage'),
  S3_ENDPOINT: str(),
  S3_REGION: str('auto'),
  S3_BUCKET: str(),
  S3_ACCESS_KEY_ID: str(),
  S3_SECRET_ACCESS_KEY: str(),

  BACKUP_LOCAL_PATH: str('./backups'),
  BACKUP_CRON: str('0 2 * * *'),
  BACKUP_RETENTION_DAYS: int(30, 1, 3650),
  BACKUP_UPLOAD_TO_CLOUD: bool(true),

  MPESA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  MPESA_CONSUMER_KEY: str(),
  MPESA_CONSUMER_SECRET: str(),
  MPESA_SHORTCODE: str(),
  MPESA_PASSKEY: str(),
  MPESA_SHORTCODE_TYPE: z.enum(['paybill', 'till']).default('paybill'),
  MPESA_CALLBACK_BASE_URL: str(),

  AFRICASTALKING_USERNAME: str('sandbox'),
  AFRICASTALKING_API_KEY: str(),
  AFRICASTALKING_SENDER_ID: str(),
  SMTP_HOST: str(),
  SMTP_PORT: int(587, 1, 65535),
  SMTP_SECURE: bool(false),
  SMTP_USER: str(),
  SMTP_PASSWORD: str(),
  MAIL_FROM: str(),

  SHA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  SHA_API_BASE_URL: str(),
  SHA_CLIENT_ID: str(),
  SHA_CLIENT_SECRET: str(),
  ETIMS_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  ETIMS_API_BASE_URL: str(),
  ETIMS_KRA_PIN: str(),
  ETIMS_BRANCH_ID: str('00'),
  ETIMS_DEVICE_SERIAL: str(),

  ICD11_CLIENT_ID: str(),
  ICD11_CLIENT_SECRET: str(),
  DHIS2_BASE_URL: str(),
  DHIS2_USERNAME: str(),
  DHIS2_PASSWORD: str(),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  LOG_DIR: str('./logs'),
  LOG_RETENTION_DAYS: int(30, 1, 3650),
  SENTRY_DSN: str(),
});

/** Treat empty strings as "not set" so defaults apply. */
function clean(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && String(v).trim() !== '') out[k] = v;
  }
  return out;
}

function base64Bytes(value) {
  try {
    return Buffer.from(value, 'base64').length;
  } catch {
    return 0;
  }
}

/** Cross-field rules that depend on mode and environment. */
function crossCheck(e) {
  const issues = [];
  const prod = e.NODE_ENV === 'production';

  if (e.DB_CLIENT === 'pg' && !e.DATABASE_URL) {
    issues.push('DATABASE_URL is required when DB_CLIENT=pg');
  }
  if (e.DB_CLIENT === 'sqlite') {
    if (e.APP_MODE !== 'local') issues.push('DB_CLIENT=sqlite is only allowed when APP_MODE=local');
    if (e.SQLCIPHER_KEY.length < 16) {
      issues.push(
        'SQLCIPHER_KEY must be at least 16 characters (the SQLite file is always encrypted)',
      );
    }
  }
  if (e.DB_POOL_MIN > e.DB_POOL_MAX) issues.push('DB_POOL_MIN cannot be greater than DB_POOL_MAX');

  if (e.APP_MODE === 'local' && !/^[A-Z0-9]{3,6}$/.test(e.FACILITY_CODE)) {
    issues.push('FACILITY_CODE must be 3-6 uppercase letters/digits when APP_MODE=local');
  }

  if (prod) {
    for (const k of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
      if (e[k].length < 32) issues.push(`${k} must be at least 32 characters in production`);
    }
    if (e.JWT_ACCESS_SECRET && e.JWT_ACCESS_SECRET === e.JWT_REFRESH_SECRET) {
      issues.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
    }
    if (base64Bytes(e.DATA_ENCRYPTION_KEY) !== 32) {
      issues.push('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded, in production');
    }
    if (e.APP_MODE === 'local' && (!e.TLS_CERT_PATH || !e.TLS_KEY_PATH)) {
      issues.push('TLS_CERT_PATH and TLS_KEY_PATH are required for a local server in production');
    }
  }

  if (e.STORAGE_DRIVER === 's3') {
    for (const k of ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
      if (!e[k]) issues.push(`${k} is required when STORAGE_DRIVER=s3`);
    }
  }
  return issues;
}

const abs = (p) => (p ? resolve(REPO_ROOT, p) : '');

/**
 * Build the validated config.
 * @param {Record<string, string | undefined>} [env] defaults to process.env (+ repo .env file)
 */
export function loadConfig(env) {
  if (!env) {
    const envFile = resolve(REPO_ROOT, '.env');
    if (existsSync(envFile) && process.env.NODE_ENV !== 'test') process.loadEnvFile(envFile);
    env = process.env;
  }

  const parsed = EnvSchema.safeParse(clean(env));
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  const e = parsed.data;
  const issues = crossCheck(e);
  if (issues.length) throw new ConfigError(issues);

  const config = {
    mode: e.APP_MODE,
    env: e.NODE_ENV,
    isProduction: e.NODE_ENV === 'production',
    isTest: e.NODE_ENV === 'test',
    port: e.PORT,
    publicBaseUrl: e.PUBLIC_BASE_URL.replace(/\/+$/, ''),
    corsOrigins: e.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    brand,
    db: {
      client: e.DB_CLIENT,
      url: e.DATABASE_URL,
      pool: { min: e.DB_POOL_MIN, max: e.DB_POOL_MAX },
      ssl: e.DB_SSL === 'require',
      sqlitePath: abs(e.SQLITE_PATH),
      sqlcipherKey: e.SQLCIPHER_KEY,
    },
    facility: { code: e.FACILITY_CODE, id: e.FACILITY_ID, deviceId: e.NODE_DEVICE_ID },
    auth: {
      accessSecret: e.JWT_ACCESS_SECRET,
      refreshSecret: e.JWT_REFRESH_SECRET,
      accessTtl: e.JWT_ACCESS_TTL,
      refreshTtl: e.JWT_REFRESH_TTL,
      dataEncryptionKey: e.DATA_ENCRYPTION_KEY,
      totpIssuer: e.TOTP_ISSUER || brand.productName,
      offlineLoginMaxHours: e.OFFLINE_LOGIN_MAX_HOURS,
      idleLockMinutes: e.IDLE_LOCK_MINUTES,
      loginMaxAttempts: e.LOGIN_MAX_ATTEMPTS,
      loginLockoutMinutes: e.LOGIN_LOCKOUT_MINUTES,
      rateLimit: { windowMs: e.RATE_LIMIT_WINDOW_MS, max: e.RATE_LIMIT_MAX },
      authRateLimit: { windowMs: e.AUTH_RATE_LIMIT_WINDOW_MS, max: e.AUTH_RATE_LIMIT_MAX },
    },
    tls: {
      certPath: abs(e.TLS_CERT_PATH),
      keyPath: abs(e.TLS_KEY_PATH),
      caPath: abs(e.TLS_CA_PATH),
    },
    sync: {
      cloudUrl: e.CLOUD_SYNC_URL.replace(/\/+$/, ''),
      deviceToken: e.SYNC_DEVICE_TOKEN,
      intervalSeconds: e.SYNC_INTERVAL_SECONDS,
      batchSize: e.SYNC_BATCH_SIZE,
      hlcMaxDriftMs: e.HLC_MAX_DRIFT_MS,
    },
    storage: {
      driver: e.STORAGE_DRIVER,
      localPath: abs(e.STORAGE_LOCAL_PATH),
      s3: {
        endpoint: e.S3_ENDPOINT,
        region: e.S3_REGION,
        bucket: e.S3_BUCKET,
        accessKeyId: e.S3_ACCESS_KEY_ID,
        secretAccessKey: e.S3_SECRET_ACCESS_KEY,
      },
    },
    backup: {
      localPath: abs(e.BACKUP_LOCAL_PATH),
      cron: e.BACKUP_CRON,
      retentionDays: e.BACKUP_RETENTION_DAYS,
      uploadToCloud: e.BACKUP_UPLOAD_TO_CLOUD,
    },
    mpesa: {
      env: e.MPESA_ENV,
      consumerKey: e.MPESA_CONSUMER_KEY,
      consumerSecret: e.MPESA_CONSUMER_SECRET,
      shortcode: e.MPESA_SHORTCODE,
      passkey: e.MPESA_PASSKEY,
      shortcodeType: e.MPESA_SHORTCODE_TYPE,
      callbackBaseUrl: e.MPESA_CALLBACK_BASE_URL.replace(/\/+$/, ''),
    },
    sms: {
      username: e.AFRICASTALKING_USERNAME,
      apiKey: e.AFRICASTALKING_API_KEY,
      senderId: e.AFRICASTALKING_SENDER_ID,
    },
    email: {
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE,
      user: e.SMTP_USER,
      password: e.SMTP_PASSWORD,
      from: e.MAIL_FROM,
    },
    sha: {
      env: e.SHA_ENV,
      baseUrl: e.SHA_API_BASE_URL,
      clientId: e.SHA_CLIENT_ID,
      clientSecret: e.SHA_CLIENT_SECRET,
    },
    etims: {
      env: e.ETIMS_ENV,
      baseUrl: e.ETIMS_API_BASE_URL,
      kraPin: e.ETIMS_KRA_PIN,
      branchId: e.ETIMS_BRANCH_ID,
      deviceSerial: e.ETIMS_DEVICE_SERIAL,
    },
    interop: {
      icd11: { clientId: e.ICD11_CLIENT_ID, clientSecret: e.ICD11_CLIENT_SECRET },
      dhis2: { baseUrl: e.DHIS2_BASE_URL, username: e.DHIS2_USERNAME, password: e.DHIS2_PASSWORD },
    },
    logging: {
      level: e.LOG_LEVEL,
      dir: abs(e.LOG_DIR),
      retentionDays: e.LOG_RETENTION_DAYS,
      sentryDsn: e.SENTRY_DSN,
    },
  };

  return deepFreeze(config);
}

function deepFreeze(obj) {
  for (const v of Object.values(obj)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(obj);
}
