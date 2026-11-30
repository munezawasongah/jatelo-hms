/**
 * Device preferences: language and theme (system / light / dark). Saved on this device;
 * a person's own language choice also travels with their cached account.
 */
import { signal, effect } from '@preact/signals';
import brand from '@jatelo-hms/shared/brand';
import { locale } from '../i18n/index.js';
import { getSetting, setSetting } from '../lib/db.js';

export const THEMES = Object.freeze(['system', 'light', 'dark']);
export const theme = signal('system');

const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)');

function applyTheme() {
  const dark = theme.value === 'dark' || (theme.value === 'system' && media?.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? brand.colors.primaryDark : brand.colors.primary);
}

export async function loadPrefs() {
  const [savedTheme, savedLocale] = await Promise.all([
    getSetting('theme', 'system'),
    getSetting('locale', null),
  ]);
  theme.value = THEMES.includes(savedTheme) ? savedTheme : 'system';
  if (brand.supportedLocales.includes(savedLocale)) locale.value = savedLocale;
  effect(applyTheme);
  effect(() => {
    document.documentElement.lang = locale.value;
  });
  media?.addEventListener?.('change', applyTheme);
}

export function setTheme(value) {
  if (!THEMES.includes(value)) return;
  theme.value = value;
  return setSetting('theme', value);
}

export function setLocale(value) {
  if (!brand.supportedLocales.includes(value)) return;
  locale.value = value;
  return setSetting('locale', value);
}
