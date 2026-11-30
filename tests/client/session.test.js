/**
 * Sign-in state machine with a fake server and an in-memory IndexedDB: online sign-in saves
 * an offline credential, offline sign-in works with it, wrong passwords lock it.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, vi } from 'vitest';

const PW = 'Mvua ya Kisumu Leo 7';
const future = Math.floor(Date.now() / 1000) + 72 * 3600;
const grant = `h.${Buffer.from(JSON.stringify({ sub: 'u1', exp: future })).toString('base64url')}.s`;
const user = {
  id: 'u1',
  username: 'atieno',
  fullName: 'Atieno Otieno',
  hasPin: false,
  locale: 'sw',
};
const facility = { id: 'f1', code: 'KSM01', name: 'Kisumu Demo Hospital' };

let serverUp = true;
globalThis.fetch = vi.fn(async (url, init) => {
  if (!serverUp) throw new TypeError('Failed to fetch');
  const body = init?.body ? JSON.parse(init.body) : {};
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  if (url === '/api/auth/login') {
    if (body.password !== PW)
      return new Response(
        JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'x' } }),
        { status: 401 },
      );
    return ok({
      accessToken: 'a1',
      csrfToken: 'c1',
      offlineGrant: grant,
      facility,
      mustChangePassword: false,
      user,
    });
  }
  if (url === '/api/auth/me')
    return ok({
      user,
      roles: ['nurse'],
      permissions: ['patients.view'],
      session: { sessionId: 's1', authMethod: 'password' },
    });
  if (url === '/api/auth/logout') return new Response(null, { status: 204 });
  return new Response('{}', { status: 404 });
});

let s;
let i18n;
beforeAll(async () => {
  s = await import('../../client/src/state/session.js');
  i18n = await import('../../client/src/i18n/index.js');
});

describe('session', () => {
  it("signs in online, applies the person's language and saves an offline credential", async () => {
    expect(await s.login({ username: 'atieno', password: PW, facility: 'ksm01' })).toBe('ready');
    expect(s.session.value).toMatchObject({
      mode: 'online',
      facility,
      permissions: ['patients.view'],
    });
    expect(s.can('patients.view')).toBe(true);
    expect(s.facilityCode.value).toBe('KSM01');
    expect(i18n.locale.value).toBe('sw');
    const { db } = await import('../../client/src/lib/db.js');
    const acc = await db.accounts.get('u1');
    expect(acc.cred.verifier).toBeTruthy();
    expect(JSON.stringify(acc)).not.toContain(PW);
    expect(new Date(acc.grantExpiresAt).getTime()).toBe(future * 1000);
  }, 30_000);

  it('locks and unlocks with the password checked on this device', async () => {
    s.lock();
    expect(s.locked.value).toBe(true);
    await expect(s.unlockWithPassword('wrong password')).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    await s.unlockWithPassword(PW);
    expect(s.locked.value).toBe(false);
  }, 30_000);

  it('signs in offline when the server cannot be reached', async () => {
    await s.logout();
    expect(s.status.value).toBe('signedOut');
    serverUp = false;
    expect(await s.login({ username: 'atieno', password: PW })).toBe('ready');
    expect(s.session.value).toMatchObject({
      mode: 'offline',
      user: { id: 'u1' },
      roles: ['nurse'],
    });
    expect(s.isOffline.value).toBe(true);
    await s.logout();
  }, 30_000);

  it('locks offline sign-in after repeated wrong passwords', async () => {
    for (let i = 0; i < 4; i += 1) {
      await expect(s.login({ username: 'atieno', password: `wrong ${i}` })).rejects.toMatchObject({
        code: 'INVALID_CREDENTIALS',
      });
    }
    await expect(s.login({ username: 'atieno', password: 'wrong 5' })).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
    await expect(s.login({ username: 'atieno', password: PW })).rejects.toMatchObject({
      code: 'ACCOUNT_LOCKED',
    });
  }, 60_000);

  it('refuses offline sign-in for unknown people and expired grants', async () => {
    await expect(s.login({ username: 'someone', password: PW })).rejects.toMatchObject({
      code: 'OFFLINE_NO_ACCOUNT',
    });
    const { db } = await import('../../client/src/lib/db.js');
    await db.accounts.update('u1', {
      lockedUntil: null,
      grantExpiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await expect(s.login({ username: 'atieno', password: PW })).rejects.toMatchObject({
      code: 'OFFLINE_EXPIRED',
    });
  }, 30_000);
});
