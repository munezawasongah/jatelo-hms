/**
 * Application errors. Each carries an HTTP status and a stable machine-readable code so
 * the API, the PWA and the sync engine can react to them consistently.
 */
export class AppError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  /** @param {{ path: string, message: string }[]} issues */
  constructor(issues) {
    super(422, 'VALIDATION_FAILED', 'Some fields are invalid', issues);
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends AppError {
  constructor(what) {
    super(404, 'NOT_FOUND', `${what} not found`);
    this.name = 'NotFoundError';
  }
}

/** Someone else changed the record since it was loaded (optimistic concurrency). */
export class VersionConflictError extends AppError {
  constructor(what, expected, actual) {
    super(409, 'VERSION_CONFLICT', `${what} was changed by someone else. Reload and try again.`, {
      expectedVersion: expected,
      currentVersion: actual,
    });
    this.name = 'VersionConflictError';
  }
}

export class DuplicateError extends AppError {
  constructor(message, field) {
    super(409, 'DUPLICATE', message, { field });
    this.name = 'DuplicateError';
  }
}

export class BusinessRuleError extends AppError {
  constructor(code, message) {
    super(422, code, message);
    this.name = 'BusinessRuleError';
  }
}

/**
 * Validate input with a Zod schema, throwing ValidationError with friendly paths.
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} input
 * @returns {T}
 */
export function validate(schema, input) {
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  throw new ValidationError(
    r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

/** True if a database error is a unique-constraint violation (PostgreSQL or SQLite). */
export function isUniqueViolation(err) {
  return (
    err?.code === '23505' ||
    err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    err?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    /UNIQUE constraint failed/i.test(err?.message ?? '')
  );
}
