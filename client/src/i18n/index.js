/**
 * English and Kiswahili. Every screen reads its text through t(); a test checks that both
 * languages have every key the source code uses.
 */
import { signal, computed } from '@preact/signals';
import brand from '@jatelo-hms/shared/brand';
import en from './en.js';
import sw from './sw.js';

export const DICTS = Object.freeze({ en, sw });
export const LANGUAGES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'sw', label: 'Kiswahili' },
]);

export const locale = signal(brand.defaultLocale);

/** BCP 47 tag for dates and numbers: Kenyan English or Kenyan Kiswahili. */
export const intlLocale = computed(() => (locale.value === 'sw' ? 'sw-KE' : 'en-KE'));

const lookup = (dict, key) =>
  key
    .split('.')
    .reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), dict);

/**
 * Translate a key, filling {placeholders}. Falls back to English, then to the key itself.
 * @param {string} key e.g. 'login.title'
 * @param {Record<string, string | number>} [vars]
 */
export function t(key, vars) {
  let text = lookup(DICTS[locale.value], key) ?? lookup(en, key);
  if (typeof text !== 'string') return key;
  if (vars) text = text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return text;
}

/** True when the key exists (used to translate server error codes). */
export const has = (key) => typeof lookup(en, key) === 'string';

export function formatDateTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat(intlLocale.value, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: brand.defaultTimezone,
  }).format(new Date(value));
}

/** Human text for any error the app can meet. */
export function errorText(err) {
  if (!err) return '';
  if (err.name === 'NetworkError') return t('errors.NETWORK');
  if (err.code && has(`errors.${err.code}`)) {
    const until = err.details?.lockedUntil;
    return t(`errors.${err.code}`, until ? { time: formatDateTime(until) } : undefined);
  }
  if (err.code === 'VALIDATION_FAILED' && Array.isArray(err.details) && err.details[0]?.message) {
    return err.details[0].message;
  }
  return err.message || t('errors.UNKNOWN');
}

/**
 * Display name of a role. Built-in roles are translated; roles an organisation created
 * itself show their code in readable form.
 */
export function roleName(code) {
  if (has(`roles.${code}`)) return t(`roles.${code}`);
  const s = String(code).replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
