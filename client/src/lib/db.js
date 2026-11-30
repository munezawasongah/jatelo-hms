/**
 * The app's own database in the browser (IndexedDB via Dexie).
 *
 *  settings  small key/value preferences for this device (language, theme, device identity…)
 *  accounts  people who signed in on this device: what offline sign-in and PIN switching
 *            need. Profile, roles and permissions are encrypted with a key derived from the
 *            person's password; only their name, username and facility are readable.
 *
 * The sync engine (Phase 2) adds its tables here in later versions.
 */
import Dexie from 'dexie';
import brand from '@jatelo-hms/shared/brand';

export const db = new Dexie(brand.productSlug);

db.version(1).stores({
  settings: '&key',
  accounts: '&userId, username, facilityCode, lastLoginAt',
});

export async function getSetting(key, fallback = null) {
  const row = await db.settings.get(key);
  return row === undefined ? fallback : row.value;
}

export function setSetting(key, value) {
  return db.settings.put({ key, value });
}

export function deleteSetting(key) {
  return db.settings.delete(key);
}

export function accountByUsername(username, facilityCode) {
  return db.accounts
    .where('username')
    .equals(String(username).trim().toLowerCase())
    .filter((a) => !facilityCode || a.facilityCode === facilityCode)
    .first();
}
