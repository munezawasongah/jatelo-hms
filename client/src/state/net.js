/**
 * Connection to the server: is it reachable, what is it (from /health), what sign-in policy
 * does it set, and how far off is this device's clock.
 */
import { signal, computed } from '@preact/signals';
import { getSetting, setSetting } from '../lib/db.js';

export const online = signal(globalThis.navigator?.onLine ?? true);
export const server = signal(null);
/** Milliseconds this device's clock is ahead (+) or behind (-) the server's. */
export const clockSkewMs = signal(0);
export const CLOCK_WARN_MS = 2 * 60_000;
export const clockWarning = computed(() => Math.abs(clockSkewMs.value) > CLOCK_WARN_MS);

export const DEFAULT_POLICY = Object.freeze({
  idleLockMinutes: 10,
  offlineLoginMaxHours: 72,
  loginMaxAttempts: 5,
  loginLockoutMinutes: 15,
});
export const policy = signal(DEFAULT_POLICY);

let timer = null;

/** Ask the server for /health. Returns true when it answered. */
export async function probe() {
  try {
    const t0 = Date.now();
    const res = await fetch('/health', { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw new Error(String(res.status));
    const info = await res.json();
    const t1 = Date.now();
    server.value = info;
    online.value = true;
    clockSkewMs.value = Math.round((t0 + t1) / 2 - new Date(info.time).getTime());
    if (info.policy) {
      policy.value = { ...DEFAULT_POLICY, ...info.policy };
      await setSetting('policy', policy.value);
    }
    if (info.facilityCode) await setSetting('serverFacilityCode', info.facilityCode);
    return true;
  } catch {
    online.value = false;
    return false;
  } finally {
    schedule();
  }
}

function schedule() {
  clearTimeout(timer);
  // Check often while offline so the app notices the connection coming back.
  timer = setTimeout(probe, online.value ? 5 * 60_000 : 15_000);
}

export async function startNetwork() {
  const saved = await getSetting('policy', null);
  if (saved) policy.value = { ...DEFAULT_POLICY, ...saved };
  globalThis.addEventListener?.('online', probe);
  globalThis.addEventListener?.('offline', () => {
    online.value = false;
    schedule();
  });
  await probe();
}

/** Call when a request fails with a network error. */
export function markUnreachable() {
  if (online.value) {
    online.value = false;
    schedule();
  }
}
