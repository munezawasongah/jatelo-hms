/**
 * User accounts: create, update, suspend/disable, admin password reset, unlock.
 * Password hashes, PIN hashes and 2FA secrets never leave this module.
 */
import { UserCreate, UserUpdate, USER_STATUSES } from '@jatelo-hms/shared/schemas/auth';
import { randomInt } from 'node:crypto';
import {
  validate,
  NotFoundError,
  DuplicateError,
  ValidationError,
  BusinessRuleError,
  isUniqueViolation,
} from '../../core/errors.js';
import { newRow, updateVersioned, fromRow, toColumns } from '../../core/records.js';
import {
  hashSecret,
  verifySecret,
  passwordProblems,
  PASSWORD_HISTORY_DEPTH,
} from '../../core/passwords.js';

const SENSITIVE = [
  'passwordHash',
  'mfaSecretEnc',
  'mfaPendingSecretEnc',
  'mfaLastStep',
  'pinHash',
  'pinFailedAttempts',
  'failedAttempts',
];

/** Database row → safe user object for the API. */
export function publicUser(row) {
  const u = fromRow(row, {
    booleans: ['must_change_password', 'mfa_enabled'],
    timestamps: [
      'password_changed_at',
      'locked_until',
      'last_login_at',
      'mfa_enabled_at',
      'pin_set_at',
    ],
  });
  if (!u) return null;
  u.hasPin = Boolean(u.pinHash);
  for (const k of SENSITIVE) delete u[k];
  return u;
}

export async function getUserRow(ctx, id) {
  const row = await ctx.db('users').where({ id, is_deleted: false }).first();
  if (!row) throw new NotFoundError('User');
  return row;
}

export async function getUser(ctx, id) {
  return publicUser(await getUserRow(ctx, id));
}

/** Throws ValidationError if the password breaks the policy or was used recently. */
export async function assertPasswordAcceptable(
  ctx,
  password,
  { userId = null, username, fullName },
) {
  const problems = passwordProblems(password, { username, fullName });
  if (!problems.length && userId) {
    const recent = await ctx
      .db('password_history')
      .where({ user_id: userId })
      .orderBy('created_at', 'desc')
      .limit(PASSWORD_HISTORY_DEPTH)
      .pluck('password_hash');
    for (const h of recent) {
      if (await verifySecret(h, password)) {
        problems.push(`Do not reuse any of your last ${PASSWORD_HISTORY_DEPTH} passwords`);
        break;
      }
    }
  }
  if (problems.length) {
    throw new ValidationError(problems.map((message) => ({ path: 'password', message })));
  }
}

/** Store a new password hash on the user and in history. Caller handles versioning. */
export async function writePassword(ctx, user, password, { mustChange }) {
  const hash = await hashSecret(password);
  const now = ctx.now().toISOString();
  await ctx
    .db('password_history')
    .insert(newRow(ctx, null, { user_id: user.id, password_hash: hash }));
  return {
    password_hash: hash,
    password_changed_at: now,
    must_change_password: mustChange,
  };
}

export async function createUser(ctx, input) {
  const { password, ...data } = validate(UserCreate, input);
  const org = await ctx
    .db('organizations')
    .where({ id: data.organizationId, is_deleted: false })
    .first('id');
  if (!org) throw new NotFoundError('Organisation');
  await assertPasswordAcceptable(ctx, password, data);

  const hash = await hashSecret(password);
  const now = ctx.now().toISOString();
  const row = newRow(ctx, null, {
    ...toColumns(data),
    password_hash: hash,
    password_changed_at: now,
    status: 'active',
  });
  try {
    await ctx.db.transaction(async (trx) => {
      await trx('users').insert(row);
      await trx('password_history').insert(
        newRow(ctx, null, { user_id: row.id, password_hash: hash }),
      );
    });
  } catch (err) {
    if (isUniqueViolation(err))
      throw new DuplicateError(`Username ${data.username} is taken`, 'username');
    throw err;
  }
  return getUser(ctx, row.id);
}

export async function updateUser(ctx, id, version, input) {
  const data = validate(UserUpdate, input);
  return publicUser(await updateVersioned(ctx, 'users', id, version, toColumns(data), 'User'));
}

/** End every active login session of a user (on this server). */
export async function revokeAllSessions(ctx, userId, reason) {
  await ctx
    .db('auth_sessions')
    .where({ user_id: userId })
    .whereNull('revoked_at')
    .update({ revoked_at: ctx.now().toISOString(), revoke_reason: reason });
}

export async function setUserStatus(ctx, id, version, status) {
  if (!USER_STATUSES.includes(status)) {
    throw new BusinessRuleError('BAD_STATUS', `Status must be one of ${USER_STATUSES.join(', ')}`);
  }
  if (ctx.userId === id && status !== 'active') {
    throw new BusinessRuleError('SELF_LOCKOUT', 'You cannot suspend or disable your own account');
  }
  const row = await updateVersioned(ctx, 'users', id, version, { status }, 'User');
  if (status !== 'active') await revokeAllSessions(ctx, id, `status_${status}`);
  return publicUser(row);
}

/** Readable temporary password, e.g. "Tanu-4821-Mibo-7305" (≈ 60 bits). */
export function generateTemporaryPassword() {
  const C = 'bcdfghjkmnprstvwz';
  const V = 'aeiou';
  const syll = () =>
    C[randomInt(C.length)].toUpperCase() +
    V[randomInt(5)] +
    C[randomInt(C.length)] +
    V[randomInt(5)];
  const num = () => String(randomInt(1000, 10000));
  return `${syll()}-${num()}-${syll()}-${num()}`;
}

/**
 * Admin resets a user's password: issues a temporary one, forces a change at next login,
 * unlocks the account and signs the user out everywhere.
 */
export async function adminResetPassword(ctx, id, version) {
  const user = await getUserRow(ctx, id);
  const temporary = generateTemporaryPassword();
  const changes = await writePassword(ctx, user, temporary, { mustChange: true });
  const row = await updateVersioned(
    ctx,
    'users',
    id,
    version,
    { ...changes, failed_attempts: 0, locked_until: null },
    'User',
  );
  await revokeAllSessions(ctx, id, 'admin_password_reset');
  return { user: publicUser(row), temporaryPassword: temporary };
}

export async function unlockUser(ctx, id) {
  await getUserRow(ctx, id);
  await ctx
    .db('users')
    .where({ id })
    .update({ failed_attempts: 0, locked_until: null, pin_failed_attempts: 0 });
  return getUser(ctx, id);
}
