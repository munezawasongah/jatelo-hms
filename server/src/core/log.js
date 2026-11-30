/**
 * Minimal error logger used until structured logging (pino) is wired in with the security
 * middleware step. Writes one JSON line to stderr; silent during tests.
 */
export function logError(err, context = {}) {
  if ((process.env.NODE_ENV === 'test' || process.env.VITEST) && !process.env.HMS_DEBUG) return;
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
