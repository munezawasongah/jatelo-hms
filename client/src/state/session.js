/**
 * Who is signed in, and every way of signing in, out, locking and unlocking.
 *
 *  status   booting → signedOut → (mfa) → (changePassword) → ready
 *  session  { mode: 'online' | 'offline', user, facility, roles, permissions, ... }
 *  locked   the idle lock screen is showing (the session is kept)
 *
 * Online sign-in: password (+ two-factor code), or PIN on a registered device.
 * Offline sign-in: password checked against the credential saved at the last online sign-in
 * on this device, within OFFLINE_LOGIN_MAX_HOURS; wrong passwords lock it like the server does.
 * Tabs stay in step: signing out or locking in one tab does the same in every tab.
 */
import { signal, computed } from '@preact/signals';
import brand from '@jatelo-hms/shared/brand';
import { createApi, ApiError, NetworkError, readCookie, CSRF_COOKIE } from '../lib/api.js';
import { db, getSetting, setSetting, deleteSetting, accountByUsername } from '../lib/db.js';
import { createCredential, openCredential, jwtClaims } from '../lib/offline-auth.js';
import { watchIdle } from '../lib/idle.js';
import { online, policy, markUnreachable, server } from './net.js';
import { setLocale } from './prefs.js';

/** An error raised by the app itself (offline checks), shaped like an API error. */
export class LocalAuthError extends Error {
  constructor(code, details) {
    super(code);
    this.name = 'LocalAuthError';
    this.code = code;
    this.details = details;
  }
}

export const status = signal('booting');
export const session = signal(null);
export const locked = signal(false);
export const mfaPending = signal(null);
/** Why the last session ended, for a message on the sign-in screen. */
export const endReason = signal(null);
export const facilityCode = signal('');
/** This device's registration: { id, code, name, kind, facilityId, facilityCode }. */
export const device = signal(null);
/** People who can quick-switch with a PIN on this device. */
export const pinAccounts = signal([]);

export const isOffline = computed(() => session.value?.mode === 'offline');
/** Signed in offline while the server is reachable again: offer to reconnect. */
export const reconnectAvailable = computed(() => isOffline.value && online.value);
export const permissions = computed(() => new Set(session.value?.permissions ?? []));
export const can = (key) => permissions.value.has(key);

const channel =
  typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel(`${brand.productSlug}-session`);

export const api = createApi({
  getDeviceId: () =>
    device.value && device.value.facilityCode === facilityCode.value ? device.value.id : null,
  getFacilityCode: () => facilityCode.value || null,
  onTokens: (r) => {
    if (session.value?.mode === 'online' && r.offlineGrant) {
      const exp = grantExpiry(r.offlineGrant);
      session.value = { ...session.value, grantExpiresAt: exp };
      void db.accounts.update(session.value.user.id, { grantExpiresAt: exp });
    }
  },
  onSessionEnded: () => {
    if (session.value?.mode === 'online') endLocal('expired');
  },
});

const grantExpiry = (token) => {
  const exp = jwtClaims(token)?.exp;
  return exp ? new Date(exp * 1000).toISOString() : null;
};

let stopIdle = null;
function startIdle() {
  stopIdle?.();
  stopIdle = watchIdle(policy.value.idleLockMinutes, () => lock(), { channel });
}

function endLocal(reason) {
  stopIdle?.();
  stopIdle = null;
  api.clearTokens();
  session.value = null;
  locked.value = false;
  mfaPending.value = null;
  endReason.value = reason;
  status.value = 'signedOut';
  void loadPinAccounts();
}

// ------------------------------------------------------------------ start-up

export async function boot() {
  device.value = await getSetting('device', null);
  facilityCode.value =
    (await getSetting('facilityCode', '')) || (await getSetting('serverFacilityCode', '')) || '';
  if (server.value?.facilityCode && !facilityCode.value)
    facilityCode.value = server.value.facilityCode;
  await loadPinAccounts();
  channel?.addEventListener('message', onChannel);
  // A refresh cookie from an earlier visit restores the session without a password. The
  // readable CSRF cookie shares its lifetime, so without it there is nothing to restore.
  if (!readCookie(CSRF_COOKIE)) {
    status.value = 'signedOut';
    return;
  }
  try {
    const tokens = await api.refresh();
    const me = await api.get('/api/auth/me');
    await startOnline(tokens, me);
  } catch (err) {
    if (err instanceof NetworkError) markUnreachable();
    status.value = 'signedOut';
  }
}

function onChannel(e) {
  const msg = e.data ?? {};
  if (msg.type === 'logout' && session.value) endLocal('signedOutElsewhere');
  else if (msg.type === 'lock' && session.value) locked.value = true;
  else if (msg.type === 'signedIn' && status.value === 'signedOut') void boot();
}

export async function loadPinAccounts() {
  const all = await db.accounts.orderBy('lastLoginAt').reverse().toArray();
  pinAccounts.value = all
    .filter((a) => a.hasPin && (!facilityCode.value || a.facilityCode === facilityCode.value))
    .slice(0, 12)
    .map(({ userId, username, fullName }) => ({ userId, username, fullName }));
}

async function chooseFacility(code) {
  const c = String(code ?? '')
    .trim()
    .toUpperCase();
  facilityCode.value = c;
  await setSetting('facilityCode', c);
}

// ------------------------------------------------------------------ online sign-in

/**
 * Become signed in from a token response + /api/auth/me.
 * @param {string | null} password when known, refreshes this device's offline credential
 */
async function startOnline(tokens, me, password = null) {
  api.setTokens(tokens);
  const facility = tokens.facility ?? session.value?.facility;
  if (facility?.code && facility.code !== facilityCode.value) await chooseFacility(facility.code);
  const grantExpiresAt = grantExpiry(tokens.offlineGrant);
  session.value = {
    mode: 'online',
    user: me.user,
    facility,
    roles: me.roles,
    permissions: me.permissions,
    sessionId: me.session?.sessionId ?? tokens.sessionId,
    authMethod: me.session?.authMethod ?? null,
    grantExpiresAt,
  };
  await rememberAccount(
    { user: me.user, facility, roles: me.roles, permissions: me.permissions, grantExpiresAt },
    password,
  );
  locked.value = false;
  endReason.value = null;
  mfaPending.value = null;
  status.value =
    me.session?.mustChangePassword || tokens.mustChangePassword ? 'changePassword' : 'ready';
  startIdle();
  channel?.postMessage({ type: 'signedIn' });
}

/** Save what offline sign-in and PIN switching need. The password is never stored. */
async function rememberAccount(
  { user, facility, roles, permissions: perms, grantExpiresAt },
  password,
) {
  const existing = await db.accounts.get(user.id);
  const record = {
    ...(existing ?? {}),
    userId: user.id,
    username: user.username,
    fullName: user.fullName,
    facilityCode: facility?.code ?? '',
    hasPin: Boolean(user.hasPin),
    lastLoginAt: new Date().toISOString(),
    grantExpiresAt,
    failedAttempts: 0,
    lockedUntil: null,
  };
  if (password) {
    record.cred = await createCredential(password, { user, facility, roles, permissions: perms });
  }
  await db.accounts.put(record);
  const lang = existing?.locale ?? user.locale;
  if (lang) await setLocale(lang);
  await loadPinAccounts();
}

/**
 * Sign in with username and password. Falls back to offline sign-in when the server cannot
 * be reached.
 * @returns {Promise<'ready'|'mfa'|'changePassword'>}
 */
export async function login({ username, password, facility }) {
  if (facility !== undefined) await chooseFacility(facility);
  try {
    const r = await api.post(
      '/api/auth/login',
      { username, password, facilityCode: facilityCode.value || undefined },
      { auth: false },
    );
    if (r.mfaRequired) {
      mfaPending.value = { mfaToken: r.mfaToken, username, password };
      status.value = 'mfa';
      return 'mfa';
    }
    api.setTokens(r);
    await startOnline(r, await api.get('/api/auth/me'), password);
    return status.value;
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    markUnreachable();
    return offlineLogin({ username, password });
  }
}

export async function completeMfa({ code, recoveryCode }) {
  const pending = mfaPending.value;
  if (!pending) throw new LocalAuthError('MFA_EXPIRED');
  const r = await api.post(
    '/api/auth/login/mfa',
    { mfaToken: pending.mfaToken, ...(recoveryCode ? { recoveryCode } : { code }) },
    { auth: false },
  );
  api.setTokens(r);
  await startOnline(r, await api.get('/api/auth/me'), pending.password);
  return status.value;
}

export function cancelMfa() {
  mfaPending.value = null;
  status.value = 'signedOut';
}

/** Quick switch: PIN on a registered device (server checks the device and a recent full sign-in). */
export async function pinLogin({ username, pin }) {
  if (!device.value) throw new LocalAuthError('DEVICE_REQUIRED');
  const r = await api.post('/api/auth/login/pin', { username, pin }, { auth: false });
  api.setTokens(r);
  await startOnline(r, await api.get('/api/auth/me'));
  return status.value;
}

// ------------------------------------------------------------------ offline sign-in

export async function offlineLogin({ username, password }) {
  const acc = await accountByUsername(username, facilityCode.value || null);
  if (!acc?.cred) throw new LocalAuthError('OFFLINE_NO_ACCOUNT');
  const now = new Date();
  if (acc.lockedUntil && new Date(acc.lockedUntil) > now) {
    throw new LocalAuthError('ACCOUNT_LOCKED', { lockedUntil: acc.lockedUntil });
  }
  if (!acc.grantExpiresAt || new Date(acc.grantExpiresAt) <= now) {
    throw new LocalAuthError('OFFLINE_EXPIRED');
  }
  const payload = await openCredential(acc.cred, password);
  if (!payload) {
    const failed = (acc.failedAttempts ?? 0) + 1;
    const lock = failed >= policy.value.loginMaxAttempts;
    const lockedUntil = lock
      ? new Date(now.getTime() + policy.value.loginLockoutMinutes * 60_000).toISOString()
      : null;
    await db.accounts.update(acc.userId, { failedAttempts: lock ? 0 : failed, lockedUntil });
    throw lock
      ? new LocalAuthError('ACCOUNT_LOCKED', { lockedUntil })
      : new LocalAuthError('INVALID_CREDENTIALS');
  }
  await db.accounts.update(acc.userId, { failedAttempts: 0, lockedUntil: null });
  session.value = {
    mode: 'offline',
    user: payload.user,
    facility: payload.facility,
    roles: payload.roles,
    permissions: payload.permissions,
    sessionId: null,
    authMethod: 'offline',
    grantExpiresAt: acc.grantExpiresAt,
  };
  if (acc.locale) await setLocale(acc.locale);
  locked.value = false;
  endReason.value = null;
  status.value = 'ready';
  startIdle();
  return 'ready';
}

/** Back online after an offline sign-in: sign in to the server with the password. */
export async function reconnect(password) {
  const s = session.value;
  if (!s) throw new LocalAuthError('SESSION_EXPIRED');
  return login({ username: s.user.username, password });
}

// ------------------------------------------------------------------ password, sign-out

export async function changePassword({ currentPassword, newPassword }) {
  await api.post('/api/auth/password', { currentPassword, newPassword });
  // New access token without the "must change password" flag.
  const tokens = await api.refresh();
  await startOnline(tokens, await api.get('/api/auth/me'), newPassword);
}

export async function logout({ everywhere = false } = {}) {
  if (session.value?.mode === 'online' && api.hasToken()) {
    try {
      await api.post(everywhere ? '/api/auth/logout-all' : '/api/auth/logout');
    } catch {
      // signing out locally still happens
    }
  }
  channel?.postMessage({ type: 'logout' });
  endLocal(everywhere ? 'signedOutEverywhere' : 'signedOut');
}

/** Hand the device to someone else: sign out and show the PIN quick-switch. */
export async function switchUser() {
  await logout();
  endReason.value = 'switchUser';
}

// ------------------------------------------------------------------ idle lock

export function lock() {
  if (!session.value || locked.value) return;
  locked.value = true;
  channel?.postMessage({ type: 'lock' });
}

/** Unlock with the password, checked on this device (works offline). */
export async function unlockWithPassword(password) {
  const s = session.value;
  if (!s) throw new LocalAuthError('SESSION_EXPIRED');
  const acc = await db.accounts.get(s.user.id);
  if (acc?.cred) {
    if (await openCredential(acc.cred, password)) {
      await db.accounts.update(acc.userId, { failedAttempts: 0 });
      locked.value = false;
      startIdle();
      return;
    }
    const failed = (acc.failedAttempts ?? 0) + 1;
    await db.accounts.update(acc.userId, { failedAttempts: failed });
    if (failed >= policy.value.loginMaxAttempts) {
      await db.accounts.update(acc.userId, { failedAttempts: 0 });
      await logout();
      endReason.value = 'lockFailures';
      return;
    }
    throw new LocalAuthError('INVALID_CREDENTIALS');
  }
  // No saved credential on this device yet (e.g. signed in with a PIN): ask the server.
  await login({ username: s.user.username, password });
}

/** Unlock with the PIN (needs the server and a registered device). */
export async function unlockWithPin(pin) {
  const s = session.value;
  if (!s) throw new LocalAuthError('SESSION_EXPIRED');
  await pinLogin({ username: s.user.username, pin });
}

// ------------------------------------------------------------------ settings

export async function setPin({ password, pin }) {
  await api.post('/api/auth/pin', { password, pin });
  session.value = { ...session.value, user: { ...session.value.user, hasPin: true } };
  await db.accounts.update(session.value.user.id, { hasPin: true });
  await loadPinAccounts();
}

export const mfaSetup = () => api.post('/api/auth/mfa/setup');

export async function mfaConfirm(code) {
  const r = await api.post('/api/auth/mfa/confirm', { code });
  session.value = { ...session.value, user: { ...session.value.user, mfaEnabled: true } };
  return r.recoveryCodes;
}

export async function mfaDisable({ password, code }) {
  await api.post('/api/auth/mfa/disable', { password, code });
  session.value = { ...session.value, user: { ...session.value.user, mfaEnabled: false } };
}

/** Register this PC/tablet at the signed-in facility (needs admin.devices_manage). */
export async function registerDevice({ name, kind }) {
  const f = session.value.facility;
  const d = await api.post(`/api/facilities/${f.id}/devices`, { name, kind });
  device.value = {
    id: d.id,
    code: d.deviceCode,
    name: d.name,
    kind: d.kind,
    facilityId: f.id,
    facilityCode: f.code,
  };
  await setSetting('device', device.value);
  return device.value;
}

export async function forgetDevice() {
  device.value = null;
  await deleteSetting('device');
}

/** Remove the signed-in person's saved data (offline sign-in, PIN tile) from this device. */
export async function forgetMeOnThisDevice() {
  const id = session.value?.user.id;
  if (id) await db.accounts.delete(id);
  await logout();
}

/** Remember a language choice for the signed-in person on this device. */
export async function rememberLocale(lang) {
  await setLocale(lang);
  const id = session.value?.user.id;
  if (id) await db.accounts.update(id, { locale: lang });
}

export { ApiError, NetworkError };
