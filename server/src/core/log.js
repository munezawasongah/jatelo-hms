/**
 * Structured logging (pino).
 *
 *  - One JSON line per event on stdout (Railway and Windows services capture it).
 *  - Local facility servers also write daily-rotated files to LOG_DIR, kept LOG_RETENTION_DAYS.
 *  - In development on a terminal, output is pretty-printed instead.
 *  - Passwords, PINs, tokens, cookies and the Authorization header are always redacted.
 *  - Silent during tests unless HMS_DEBUG is set.
 *
 * The server creates the logger once at start-up and registers it with setLogger(); code
 * that has no request at hand logs through getLogger() / logError().
 */
import { join } from 'node:path';
import pino from 'pino';
import pinoPretty from 'pino-pretty';

export const REDACT_PATHS = Object.freeze([
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.temporaryPassword',
  '*.pin',
  '*.code',
  '*.recoveryCode',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.offlineGrant',
  '*.mfaToken',
  '*.csrfToken',
  '*.secret',
]);

const inTests = () =>
  (process.env.NODE_ENV === 'test' || process.env.VITEST) && !process.env.HMS_DEBUG;

/**
 * @param {ReturnType<typeof import('../config/index.js').loadConfig>} config
 * @param {{ destination?: import('pino').DestinationStream, level?: string }} [opts]
 *   destination: write to this stream instead of stdout/files (tests)
 */
export function createLogger(config, opts = {}) {
  const options = {
    level: opts.level ?? (inTests() && !opts.destination ? 'silent' : config.logging.level),
    base: {
      service: config.brand.productSlug,
      mode: config.mode,
      ...(config.facility.code ? { facility: config.facility.code } : {}),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
    formatters: { level: (label) => ({ level: label }) },
    serializers: { err: pino.stdSerializers.err },
  };
  if (opts.destination) return pino(options, opts.destination);
  if (options.level === 'silent') return pino(options);

  const level = config.logging.level;
  const pretty = config.env === 'development' && process.stdout.isTTY;
  const streams = [
    {
      level,
      stream: pretty
        ? pinoPretty({
            colorize: true,
            translateTime: 'SYS:yyyy-mm-dd HH:MM:ss',
            ignore: 'pid,hostname',
          })
        : pino.destination({ dest: 1, sync: false }),
    },
  ];
  if (config.mode === 'local' && config.logging.dir) {
    streams.push({
      level,
      stream: pino.transport({
        target: 'pino-roll',
        options: {
          file: join(config.logging.dir, config.brand.productSlug),
          extension: '.log',
          frequency: 'daily',
          dateFormat: 'yyyy-MM-dd',
          size: '50m',
          mkdir: true,
          limit: { count: config.logging.retentionDays },
        },
      }),
    });
  }
  return pino(options, pino.multistream(streams));
}

let current = null;

/** Register the process-wide logger (server start-up). */
export function setLogger(logger) {
  current = logger;
}

/** The process-wide logger, or null before start-up (CLIs, tests). */
export function getLogger() {
  return current;
}

/**
 * Log an unexpected error. Uses the process logger when there is one; otherwise one JSON line
 * on stderr. Silent during tests.
 */
export function logError(err, context = {}) {
  if (current) {
    current.error({ err, ...context }, err?.message ?? 'error');
    return;
  }
  if (inTests()) return;
  process.stderr.write(
    `${JSON.stringify({
      level: 'error',
      time: new Date().toISOString(),
      message: err?.message,
      stack: err?.stack,
      ...context,
    })}\n`,
  );
}
