/**
 * Authentication: password login, two-factor (TOTP + recovery codes), PIN quick-switch,
 * refresh-token rotation with theft detection, logout, password change, PIN and 2FA setup.
 *
 * Security properties:
 *  - Unknown usernames take the same time as wrong passwords (no username discovery).
 *  - LOGIN_MAX_ATTEMPTS failures lock the account for LOGIN_LOCKOUT_MINUTES.
 *  - Refresh tokens are single-use. Re-using an old one (a sign of theft) ends the session.
 *  - Every access token is checked against its session, so logout/suspension is immediate.
 *  - A TOTP code can never be used twice; recovery codes are single-use.
 *  - PIN login only works on a device where the same user did a full login in the last 12 h.
 *  - Sign-ins, failures, lockouts, sign-outs, token theft and credential changes are written
 *    to the hash-chained audit trail.
 */
import { authenticator as baseAuthenticator } from 'otplib';
import { randomInt } from 'node:crypto';
import {
  LoginRequest,
  MfaLoginRequest,
  PinLoginRequest,
  ChangePasswordRequest,
  SetPinRequest,
  MfaConfirmRequest,
  MfaDisableRequest,
} from '@jatelo-hms/shared/schemas/auth';
import { AppError, BusinessRuleError, validate } from '../../core/errors.js';
import { newRow as syncedRow, withTrx } from '../../core/records.js';

// Auth tables are node-local (never synced): no HLC / origin-device columns.
const newRow = (ctx, facilityId, data) => syncedRow(ctx, facilityId, data, { local: true });
import { hashSecret, verifySecret, burnVerifyTime, needsRehash } from '../../core/passwords.js';
import { encrypt, decrypt, sha256, randomToken } from '../../core/crypto.js';
import { recordAudit } from '../audit/service.js';
import { ttlSeconds, TokenError } from '../../core/tokens.js';
import {
  publicUser,
  getUserRow,
  assertPasswordAcceptable,
  writePassword,
  revokeAllSessions,
} from '../users/service.js';

export const PIN_WINDOW_HOURS = 12;
export const PIN_MAX_ATTEMPTS = 5;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

class AuthError extends AppError {
  constructor(code, message, status = 401, details) {
    super(status, code, message, details);
    this.name = 'AuthError';
  }
}

const isTrue = (v) => v === true || v === 1 || v === '1';
const INVALID = () => new AuthError('INVALID_CREDENTIALS', 'Invalid username or password');

/**
 * @param {{ config: any, tokens: ReturnType<typeof import('../../core/tokens.js').createTokenService>, encryptionKey: Buffer }} deps
 */
export function createAuthService({ config, tokens, encryptionKey }) {
  const refreshTtl = ttlSeconds(config.auth.refreshTtl);
  const maxAttempts = config.auth.loginMaxAttempts;
  const lockoutMs = config.auth.loginLockoutMinutes * 60_000;

  const totp = (now) => baseAuthenticator.clone({ window: 1, epoch: now.getTime() });

  // ------------------------------------------------------------------ helpers

  async function resolveFacility(ctx, facilityCode) {
    let q;
    if (facilityCode) q = { code: facilityCode };
    else if (config.mode === 'local' && config.facility.id) q = { id: config.facility.id };
    else if (config.mode === 'local' && config.facility.code) q = { code: config.facility.code };
    else throw new AuthError('FACILITY_REQUIRED', 'Choose the facility to sign in to', 422);
    const f = await ctx
      .db('facilities')
      .where({ ...q, is_deleted: false })
      .first();
    if (!f || !isTrue(f.is_active))
      throw new AuthError('FACILITY_UNKNOWN', 'Unknown or inactive facility', 422);
    return f;
  }

  async function resolveDevice(ctx, facility, deviceId) {
    if (!deviceId) return null;
    const d = await ctx.db('devices').where({ id: deviceId, facility_id: facility.id }).first();
    if (!d)
      throw new AuthError('DEVICE_UNKNOWN', 'This device is not registered at this facility', 403);
    if (d.status !== 'active')
      throw new AuthError('DEVICE_REVOKED', 'This device has been revoked', 403);
    return d;
  }

  async function recordAttempt(
    ctx,
    facilityId,
    { username, userId = null, method, success, reason = '' },
    meta,
  ) {
    if (!success) {
      // Successful sign-ins are audited when the session is created (with its id).
      await recordAudit(ctx, {
        action:
          reason === 'locked_now'
            ? 'auth.account_locked'
            : method === 'step_up'
              ? 'auth.password_confirm_failed'
              : 'auth.sign_in_failed',
        entityType: 'user',
        entityId: userId ?? '',
        outcome: 'failure',
        reason,
        actorUserId: userId,
        actorUsername: String(username),
        sessionId: ctx.meta?.sessionId ?? null,
        facilityId,
        ip: meta.ip,
        userAgent: meta.userAgent,
        metadata: { method },
      });
    }
    await ctx.db('login_attempts').insert(
      newRow({ ...ctx, deviceId: meta.deviceId ?? null }, facilityId, {
        username: String(username).slice(0, 40),
        user_id: userId,
        method,
        success,
        reason,
        ip: String(meta.ip ?? '').slice(0, 64),
        user_agent: String(meta.userAgent ?? '').slice(0, 300),
      }),
    );
  }

  function assertUsable(user, now) {
    if (user.status !== 'active') {
      throw new AuthError('ACCOUNT_INACTIVE', 'This account is suspended or disabled', 403);
    }
    if (user.locked_until && new Date(user.locked_until) > now) {
      throw new AuthError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', 423, {
        lockedUntil: new Date(user.locked_until).toISOString(),
      });
    }
  }

  async function registerFailure(ctx, user) {
    const attempts = Number(user.failed_attempts) + 1;
    if (attempts >= maxAttempts) {
      await ctx
        .db('users')
        .where({ id: user.id })
        .update({
          failed_attempts: 0,
          locked_until: new Date(ctx.now().getTime() + lockoutMs).toISOString(),
        });
      return true;
    }
    await ctx.db('users').where({ id: user.id }).update({ failed_attempts: attempts });
    return false;
  }

  /** Create a session + refresh token + access token + offline grant. */
  async function issueSession(ctx, { user, facility, device, method }, meta) {
    const now = ctx.now();
    const rawRefresh = randomToken(32);
    const expires = new Date(now.getTime() + refreshTtl * 1000).toISOString();
    const session = newRow({ ...ctx, userId: user.id, deviceId: device?.id ?? null }, facility.id, {
      user_id: user.id,
      device_id: device?.id ?? null,
      auth_method: method,
      ip: String(meta.ip ?? '').slice(0, 64),
      user_agent: String(meta.userAgent ?? '').slice(0, 300),
      last_used_at: now.toISOString(),
      expires_at: expires,
    });
    await ctx.db.transaction(async (trx) => {
      await trx('auth_sessions').insert(session);
      await trx('refresh_tokens').insert(
        newRow(withTrx(ctx, trx), facility.id, {
          session_id: session.id,
          token_hash: sha256(rawRefresh),
          expires_at: expires,
        }),
      );
      await trx('users').where({ id: user.id }).update({
        failed_attempts: 0,
        locked_until: null,
        pin_failed_attempts: 0,
        last_login_at: now.toISOString(),
      });
      await recordAudit(withTrx(ctx, trx), {
        action: 'auth.signed_in',
        entityType: 'user',
        entityId: user.id,
        actorUserId: user.id,
        actorUsername: user.username,
        sessionId: session.id,
        facilityId: facility.id,
        orgId: user.organization_id,
        ip: meta.ip,
        userAgent: meta.userAgent,
        metadata: { method, deviceId: device?.id ?? null },
      });
    });
    return buildTokens(
      { user, facility, device, sessionId: session.id, method },
      rawRefresh,
      expires,
    );
  }

  async function buildTokens(
    { user, facility, device, sessionId, method },
    rawRefresh,
    refreshExpires,
  ) {
    const mustChange = isTrue(user.must_change_password);
    const accessToken = await tokens.signAccess({
      userId: user.id,
      orgId: user.organization_id,
      facilityId: facility.id,
      sessionId,
      deviceId: device?.id ?? null,
      mustChangePassword: mustChange,
      authMethod: method,
    });
    const offlineGrant = await tokens.signOfflineGrant({
      userId: user.id,
      orgId: user.organization_id,
      facilityId: facility.id,
      fullName: user.full_name,
    });
    return {
      accessToken,
      expiresIn: tokens.accessTtlSeconds,
      refreshToken: rawRefresh,
      refreshExpiresAt: refreshExpires,
      offlineGrant,
      offlineGrantExpiresIn: tokens.offlineTtlSeconds,
      mustChangePassword: mustChange,
      sessionId,
      facility: { id: facility.id, code: facility.code, name: facility.name },
      user: publicUser(user),
    };
  }

  async function findUser(ctx, facility, username) {
    return ctx
      .db('users')
      .where({ organization_id: facility.organization_id, username, is_deleted: false })
      .first();
  }

  /** Verify a TOTP code and remember its time-step so it cannot be replayed. */
  async function checkTotp(ctx, user, secretEnc, code) {
    const secret = decrypt(encryptionKey, secretEnc, user.id);
    const now = ctx.now();
    const delta = totp(now).checkDelta(code, secret);
    if (delta === null) return false;
    const step = Math.floor(now.getTime() / 30_000) + delta;
    if (step <= Number(user.mfa_last_step)) return false; // already used
    const n = await ctx
      .db('users')
      .where({ id: user.id, mfa_last_step: user.mfa_last_step })
      .update({ mfa_last_step: step });
    return n === 1;
  }

  // ------------------------------------------------------------------ login

  async function login(ctx, input, meta = {}) {
    const { username, password, facilityCode } = validate(LoginRequest, input);
    const facility = await resolveFacility(ctx, facilityCode);
    const device = await resolveDevice(ctx, facility, meta.deviceId);
    const user = await findUser(ctx, facility, username);

    if (!user) {
      await burnVerifyTime(password);
      await recordAttempt(
        ctx,
        facility.id,
        { username, method: 'password', success: false, reason: 'unknown_user' },
        meta,
      );
      throw INVALID();
    }
    try {
      assertUsable(user, ctx.now());
    } catch (err) {
      await recordAttempt(
        ctx,
        facility.id,
        {
          username,
          userId: user.id,
          method: 'password',
          success: false,
          reason: err.code.toLowerCase(),
        },
        meta,
      );
      throw err;
    }

    if (!(await verifySecret(user.password_hash, password))) {
      const locked = await registerFailure(ctx, user);
      await recordAttempt(
        ctx,
        facility.id,
        {
          username,
          userId: user.id,
          method: 'password',
          success: false,
          reason: locked ? 'locked_now' : 'bad_password',
        },
        meta,
      );
      if (locked) {
        throw new AuthError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', 423, {
          lockedUntil: new Date(ctx.now().getTime() + lockoutMs).toISOString(),
        });
      }
      throw INVALID();
    }

    // Transparently upgrade old hashes when parameters are strengthened.
    if (needsRehash(user.password_hash)) {
      await ctx
        .db('users')
        .where({ id: user.id })
        .update({ password_hash: await hashSecret(password) });
    }

    if (isTrue(user.mfa_enabled)) {
      await recordAttempt(
        ctx,
        facility.id,
        { username, userId: user.id, method: 'password', success: true, reason: 'mfa_pending' },
        meta,
      );
      return {
        mfaRequired: true,
        mfaToken: await tokens.signMfaTicket({
          userId: user.id,
          facilityId: facility.id,
          deviceId: device?.id,
        }),
      };
    }

    await recordAttempt(
      ctx,
      facility.id,
      { username, userId: user.id, method: 'password', success: true },
      meta,
    );
    return issueSession(ctx, { user, facility, device, method: 'password' }, meta);
  }

  async function completeMfa(ctx, input, meta = {}) {
    const { mfaToken, code, recoveryCode } = validate(MfaLoginRequest, input);
    if (!code && !recoveryCode)
      throw new AuthError('MFA_CODE_REQUIRED', 'Enter your 6-digit code', 422);
    let ticket;
    try {
      ticket = await tokens.verifyMfaTicket(mfaToken);
    } catch {
      throw new AuthError('MFA_EXPIRED', 'Sign-in timed out. Enter your password again.');
    }
    const user = await getUserRow(ctx, ticket.sub);
    const facility = await ctx.db('facilities').where({ id: ticket.fac }).first();
    const device = await resolveDevice(ctx, facility, ticket.dev ?? meta.deviceId);
    assertUsable(user, ctx.now());

    let ok = false;
    if (code) ok = await checkTotp(ctx, user, user.mfa_secret_enc, code);
    else {
      const n = await ctx
        .db('user_recovery_codes')
        .where({ user_id: user.id, code_hash: sha256(recoveryCode), is_deleted: false })
        .whereNull('used_at')
        // Bump version + HLC so "used" syncs to every node: a code can't be reused elsewhere.
        .update({
          used_at: ctx.now().toISOString(),
          updated_at: ctx.now().toISOString(),
          version: ctx.db.raw('?? + 1', ['version']),
          hlc: ctx.clock.tick(),
        });
      ok = n === 1;
    }
    if (!ok) {
      const locked = await registerFailure(ctx, user);
      await recordAttempt(
        ctx,
        facility.id,
        {
          username: user.username,
          userId: user.id,
          method: 'mfa',
          success: false,
          reason: locked ? 'locked_now' : 'bad_code',
        },
        meta,
      );
      throw new AuthError(
        locked ? 'ACCOUNT_LOCKED' : 'MFA_INVALID',
        locked ? 'Too many failed attempts. Try again later.' : 'That code is not valid',
        locked ? 423 : 401,
      );
    }
    await recordAttempt(
      ctx,
      facility.id,
      {
        username: user.username,
        userId: user.id,
        method: 'mfa',
        success: true,
        reason: recoveryCode ? 'recovery_code' : '',
      },
      meta,
    );
    return issueSession(ctx, { user, facility, device, method: 'mfa' }, meta);
  }

  async function pinLogin(ctx, input, meta = {}) {
    const { username, pin } = validate(PinLoginRequest, input);
    const facility = await resolveFacility(ctx, meta.facilityCode);
    if (!meta.deviceId)
      throw new AuthError('DEVICE_REQUIRED', 'PIN sign-in only works on a registered device', 403);
    const device = await resolveDevice(ctx, facility, meta.deviceId);
    const user = await findUser(ctx, facility, username);
    const fail = async (reason) => {
      await recordAttempt(
        ctx,
        facility.id,
        { username, userId: user?.id ?? null, method: 'pin', success: false, reason },
        meta,
      );
      return new AuthError('PIN_INVALID', 'PIN sign-in failed. Use your password.');
    };
    if (!user || !user.pin_hash) {
      await burnVerifyTime(pin);
      throw await fail(user ? 'no_pin' : 'unknown_user');
    }
    assertUsable(user, ctx.now());
    if (Number(user.pin_failed_attempts) >= PIN_MAX_ATTEMPTS) throw await fail('pin_locked');

    const since = new Date(ctx.now().getTime() - PIN_WINDOW_HOURS * 3600_000).toISOString();
    const recentFull = await ctx
      .db('auth_sessions')
      .where({ user_id: user.id, device_id: device.id })
      .whereIn('auth_method', ['password', 'mfa'])
      .where('created_at', '>=', since)
      .first('id');
    if (!recentFull) throw await fail('no_recent_full_login');

    if (!(await verifySecret(user.pin_hash, pin))) {
      await ctx
        .db('users')
        .where({ id: user.id })
        .update({ pin_failed_attempts: Number(user.pin_failed_attempts) + 1 });
      throw await fail('bad_pin');
    }
    await recordAttempt(
      ctx,
      facility.id,
      { username, userId: user.id, method: 'pin', success: true },
      meta,
    );
    return issueSession(ctx, { user, facility, device, method: 'pin' }, meta);
  }

  // ------------------------------------------------------------------ refresh / logout

  async function refresh(ctx, rawToken) {
    if (!rawToken) throw new AuthError('SESSION_EXPIRED', 'Please sign in again');
    const tok = await ctx
      .db('refresh_tokens')
      .where({ token_hash: sha256(rawToken) })
      .first();
    if (!tok) throw new AuthError('SESSION_EXPIRED', 'Please sign in again');
    const session = await ctx.db('auth_sessions').where({ id: tok.session_id }).first();
    const now = ctx.now();

    if (tok.used_at) {
      // A refresh token was presented twice: someone copied it. Kill the whole session.
      await ctx
        .db('auth_sessions')
        .where({ id: session.id })
        .whereNull('revoked_at')
        .update({ revoked_at: now.toISOString(), revoke_reason: 'token_reuse' });
      await recordAudit(ctx, {
        action: 'auth.token_reuse_detected',
        entityType: 'session',
        entityId: session.id,
        outcome: 'denied',
        actorUserId: session.user_id,
        sessionId: session.id,
        facilityId: session.facility_id,
        reason: 'A used refresh token was presented again; the session was ended',
      });
      throw new AuthError(
        'SESSION_REVOKED',
        'Your session was ended for security reasons. Please sign in again.',
      );
    }
    if (
      session.revoked_at ||
      new Date(session.expires_at) <= now ||
      new Date(tok.expires_at) <= now
    ) {
      throw new AuthError('SESSION_EXPIRED', 'Please sign in again');
    }
    const user = await getUserRow(ctx, session.user_id);
    assertUsable(user, now);
    const facility = await ctx.db('facilities').where({ id: session.facility_id }).first();
    const device = session.device_id ? await resolveDevice(ctx, facility, session.device_id) : null;

    const rawNext = randomToken(32);
    // Sliding expiry, never beyond the configured refresh lifetime from now.
    const expires = new Date(now.getTime() + refreshTtl * 1000).toISOString();
    await ctx.db.transaction(async (trx) => {
      const claimed = await trx('refresh_tokens')
        .where({ id: tok.id })
        .whereNull('used_at')
        .update({ used_at: now.toISOString() });
      if (claimed !== 1) throw new AuthError('SESSION_EXPIRED', 'Please sign in again');
      await trx('refresh_tokens').insert(
        newRow(withTrx(ctx, trx), session.facility_id, {
          session_id: session.id,
          token_hash: sha256(rawNext),
          expires_at: expires,
        }),
      );
      await trx('auth_sessions')
        .where({ id: session.id })
        .update({ last_used_at: now.toISOString(), expires_at: expires });
    });
    return buildTokens(
      { user, facility, device, sessionId: session.id, method: session.auth_method },
      rawNext,
      expires,
    );
  }

  async function logout(ctx, sessionId) {
    await ctx
      .db('auth_sessions')
      .where({ id: sessionId })
      .whereNull('revoked_at')
      .update({ revoked_at: ctx.now().toISOString(), revoke_reason: 'logout' });
    await recordAudit(ctx, {
      action: 'auth.signed_out',
      entityType: 'session',
      entityId: sessionId,
      sessionId,
    });
  }

  async function logoutAll(ctx, userId) {
    await revokeAllSessions(ctx, userId, 'logout_all');
    await recordAudit(ctx, {
      action: 'auth.signed_out_everywhere',
      entityType: 'user',
      entityId: userId,
    });
  }

  /**
   * Ask a signed-in user for their password again before a sensitive action (e.g. break-the-
   * glass). Wrong passwords count towards the lockout exactly like failed sign-ins.
   * @returns {Promise<boolean>}
   */
  async function confirmPassword(ctx, userId, password, meta = {}) {
    const user = await getUserRow(ctx, userId);
    assertUsable(user, ctx.now());
    const facilityId = ctx.meta?.facilityId;
    if (await verifySecret(user.password_hash, String(password ?? ''))) {
      if (Number(user.failed_attempts) > 0) {
        await ctx.db('users').where({ id: user.id }).update({ failed_attempts: 0 });
      }
      return true;
    }
    const locked = await registerFailure(ctx, user);
    await recordAttempt(
      ctx,
      facilityId,
      {
        username: user.username,
        userId: user.id,
        method: 'step_up',
        success: false,
        reason: locked ? 'locked_now' : 'bad_password',
      },
      meta,
    );
    if (locked) {
      throw new AuthError('ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', 423, {
        lockedUntil: new Date(ctx.now().getTime() + lockoutMs).toISOString(),
      });
    }
    return false;
  }

  /** Validate a bearer token and its session. Returns the auth context for the request. */
  async function authenticate(ctx, bearer) {
    let claims;
    try {
      claims = await tokens.verifyAccess(bearer);
    } catch (err) {
      throw new AuthError(
        err instanceof TokenError && err.expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
        'Please sign in again',
      );
    }
    const session = await ctx
      .db('auth_sessions')
      .where({ id: claims.sid })
      .first('revoked_at', 'expires_at', 'user_id');
    if (!session || session.revoked_at || session.user_id !== claims.sub) {
      throw new AuthError('SESSION_REVOKED', 'Please sign in again');
    }
    const user = await ctx
      .db('users')
      .where({ id: claims.sub })
      .first('status', 'must_change_password', 'locked_until');
    if (!user || user.status !== 'active')
      throw new AuthError('ACCOUNT_INACTIVE', 'This account is suspended or disabled', 403);
    return {
      userId: claims.sub,
      orgId: claims.org,
      facilityId: claims.fac,
      sessionId: claims.sid,
      deviceId: claims.dev,
      authMethod: claims.amr,
      mustChangePassword: isTrue(user.must_change_password),
    };
  }

  // ------------------------------------------------------------------ self-service

  async function changePassword(ctx, auth, input) {
    const { currentPassword, newPassword } = validate(ChangePasswordRequest, input);
    const user = await getUserRow(ctx, auth.userId);
    if (!(await verifySecret(user.password_hash, currentPassword))) {
      throw new AuthError('INVALID_CREDENTIALS', 'Your current password is not correct');
    }
    if (currentPassword === newPassword) {
      throw new BusinessRuleError(
        'PASSWORD_UNCHANGED',
        'Choose a different password from your current one',
      );
    }
    await assertPasswordAcceptable(ctx, newPassword, {
      userId: user.id,
      username: user.username,
      fullName: user.full_name,
    });
    const changes = await writePassword(ctx, user, newPassword, { mustChange: false });
    await ctx
      .db('users')
      .where({ id: user.id })
      .update({
        ...changes,
        version: Number(user.version) + 1,
        updated_at: ctx.now().toISOString(),
        updated_by: user.id,
        hlc: ctx.clock.tick(),
      });
    // Sign out every OTHER session; keep this one.
    await ctx
      .db('auth_sessions')
      .where({ user_id: user.id })
      .whereNot({ id: auth.sessionId })
      .whereNull('revoked_at')
      .update({ revoked_at: ctx.now().toISOString(), revoke_reason: 'password_changed' });
    await recordAudit(ctx, {
      action: 'auth.password_changed',
      entityType: 'user',
      entityId: user.id,
      metadata: { wasTemporary: isTrue(user.must_change_password), otherSessionsEnded: true },
    });
    const fresh = await getUserRow(ctx, user.id);
    const facility = await ctx.db('facilities').where({ id: auth.facilityId }).first();
    const accessToken = await tokens.signAccess({
      userId: fresh.id,
      orgId: fresh.organization_id,
      facilityId: auth.facilityId,
      sessionId: auth.sessionId,
      deviceId: auth.deviceId,
      mustChangePassword: false,
      authMethod: auth.authMethod,
    });
    return {
      accessToken,
      expiresIn: tokens.accessTtlSeconds,
      offlineGrant: await tokens.signOfflineGrant({
        userId: fresh.id,
        orgId: fresh.organization_id,
        facilityId: facility.id,
        fullName: fresh.full_name,
      }),
      user: publicUser(fresh),
    };
  }

  async function setPin(ctx, auth, input) {
    const { password, pin } = validate(SetPinRequest, input);
    const user = await getUserRow(ctx, auth.userId);
    if (!(await verifySecret(user.password_hash, password))) {
      throw new AuthError('INVALID_CREDENTIALS', 'Your password is not correct');
    }
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
      throw new BusinessRuleError(
        'PIN_TOO_SIMPLE',
        'Choose a PIN that is not a repeated or sequential number',
      );
    }
    await ctx
      .db('users')
      .where({ id: user.id })
      .update({
        pin_hash: await hashSecret(pin),
        pin_set_at: ctx.now().toISOString(),
        pin_failed_attempts: 0,
        version: Number(user.version) + 1,
        updated_at: ctx.now().toISOString(),
        updated_by: user.id,
        hlc: ctx.clock.tick(),
      });
    await recordAudit(ctx, {
      action: user.pin_hash ? 'auth.pin_changed' : 'auth.pin_set',
      entityType: 'user',
      entityId: user.id,
    });
    return { hasPin: true };
  }

  async function mfaSetup(ctx, auth) {
    const user = await getUserRow(ctx, auth.userId);
    if (isTrue(user.mfa_enabled))
      throw new BusinessRuleError('MFA_ALREADY_ON', 'Two-factor sign-in is already on');
    const secret = baseAuthenticator.generateSecret(20);
    await ctx
      .db('users')
      .where({ id: user.id })
      .update({ mfa_pending_secret_enc: encrypt(encryptionKey, secret, user.id) });
    const facility = await ctx.db('facilities').where({ id: auth.facilityId }).first('code');
    const label = `${user.username}@${facility?.code ?? ''}`;
    return {
      secret,
      otpauthUrl: baseAuthenticator.keyuri(label, config.auth.totpIssuer, secret),
    };
  }

  async function mfaConfirm(ctx, auth, input) {
    const { code } = validate(MfaConfirmRequest, input);
    const user = await getUserRow(ctx, auth.userId);
    if (!user.mfa_pending_secret_enc)
      throw new BusinessRuleError('MFA_NOT_STARTED', 'Start two-factor setup first');
    if (!(await checkTotp(ctx, user, user.mfa_pending_secret_enc, code))) {
      throw new AuthError(
        'MFA_INVALID',
        'That code is not valid. Check the time on your phone.',
        422,
      );
    }
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const pick = () =>
        Array.from(
          { length: 5 },
          () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)],
        ).join('');
      return `${pick()}-${pick()}`;
    });
    const fresh = await getUserRow(ctx, user.id);
    await ctx.db.transaction(async (trx) => {
      const t = withTrx(ctx, trx);
      await trx('user_recovery_codes')
        .where({ user_id: user.id })
        .update({ is_deleted: true, deleted_at: ctx.now().toISOString() });
      await trx('user_recovery_codes').insert(
        codes.map((c) => syncedRow(t, null, { user_id: user.id, code_hash: sha256(c) })),
      );
      await trx('users')
        .where({ id: user.id })
        .update({
          mfa_enabled: true,
          mfa_secret_enc: user.mfa_pending_secret_enc,
          mfa_pending_secret_enc: null,
          mfa_enabled_at: ctx.now().toISOString(),
          version: Number(fresh.version) + 1,
          updated_at: ctx.now().toISOString(),
          updated_by: user.id,
          hlc: ctx.clock.tick(),
        });
      await recordAudit(t, {
        action: 'auth.mfa_enabled',
        entityType: 'user',
        entityId: user.id,
        metadata: { recoveryCodesIssued: RECOVERY_CODE_COUNT },
      });
    });
    return { enabled: true, recoveryCodes: codes };
  }

  async function mfaDisable(ctx, auth, input) {
    const { password, code } = validate(MfaDisableRequest, input);
    const user = await getUserRow(ctx, auth.userId);
    if (!isTrue(user.mfa_enabled))
      throw new BusinessRuleError('MFA_NOT_ON', 'Two-factor sign-in is not on');
    if (
      !(await verifySecret(user.password_hash, password)) ||
      !(await checkTotp(ctx, user, user.mfa_secret_enc, code))
    ) {
      throw new AuthError('INVALID_CREDENTIALS', 'Password or code is not correct');
    }
    await ctx.db.transaction(async (trx) => {
      await trx('user_recovery_codes')
        .where({ user_id: user.id })
        .update({ is_deleted: true, deleted_at: ctx.now().toISOString() });
      await trx('users')
        .where({ id: user.id })
        .update({
          mfa_enabled: false,
          mfa_secret_enc: null,
          mfa_enabled_at: null,
          version: Number(user.version) + 1,
          updated_at: ctx.now().toISOString(),
          updated_by: user.id,
          hlc: ctx.clock.tick(),
        });
      await recordAudit(withTrx(ctx, trx), {
        action: 'auth.mfa_disabled',
        entityType: 'user',
        entityId: user.id,
      });
    });
    return { enabled: false };
  }

  return {
    login,
    completeMfa,
    pinLogin,
    refresh,
    logout,
    logoutAll,
    confirmPassword,
    authenticate,
    changePassword,
    setPin,
    mfaSetup,
    mfaConfirm,
    mfaDisable,
    refreshTtlSeconds: refreshTtl,
  };
}
