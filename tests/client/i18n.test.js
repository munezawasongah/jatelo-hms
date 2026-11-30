/**
 * Every text the app shows exists in English and Kiswahili.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import en from '../../client/src/i18n/en.js';
import sw from '../../client/src/i18n/sw.js';
import { SYSTEM_ROLES } from '../../shared/permissions/catalogue.js';
import { DEVICE_KINDS } from '../../shared/schemas/tenancy.js';

const SRC = fileURLToPath(new URL('../../client/src/', import.meta.url));
const SERVER = fileURLToPath(new URL('../../server/src/', import.meta.url));

const keys = (obj, prefix = '') =>
  Object.entries(obj).flatMap(([k, v]) =>
    typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
const files = (dir, re) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p, re) : re.test(n) ? [p] : [];
  });
const get = (dict, key) => key.split('.').reduce((n, k) => n?.[k], dict);

describe('translations', () => {
  it('English and Kiswahili have exactly the same keys', () => {
    expect(keys(sw).sort()).toEqual(keys(en).sort());
  });

  it('every translation is a non-empty string with the same placeholders', () => {
    for (const k of keys(en)) {
      expect(typeof get(sw, k), k).toBe('string');
      expect(get(sw, k).trim().length, k).toBeGreaterThan(0);
      const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(ph(get(sw, k)), k).toEqual(ph(get(en, k)));
    }
  });

  it('every key used in the client source exists', () => {
    const used = new Set();
    for (const f of files(SRC, /\.(js|jsx)$/)) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
      for (const m of text.matchAll(/label: '([a-z]+\.[a-zA-Z0-9_.]+)'/g)) used.add(m[1]);
    }
    const missing = [...used].filter((k) => typeof get(en, k) !== 'string');
    expect(missing).toEqual([]);
  });

  it('covers every value of the lists the screens translate', () => {
    for (const r of SYSTEM_ROLES) expect(get(en, `roles.${r.code}`), r.code).toBeTypeOf('string');
    for (const k of DEVICE_KINDS) expect(get(en, `device.kinds.${k}`), k).toBeTypeOf('string');
    for (const th of ['system', 'light', 'dark'])
      expect(get(en, `settings.themes.${th}`)).toBeTypeOf('string');
    for (const m of ['local', 'cloud']) expect(get(en, `home.mode.${m}`)).toBeTypeOf('string');
    for (const r of ['expired', 'signedOutElsewhere', 'signedOutEverywhere', 'lockFailures']) {
      expect(get(en, `login.ended.${r}`)).toBeTypeOf('string');
    }
  });

  it('explains every error code the sign-in and security code can return', () => {
    const codes = new Set();
    for (const f of [
      ...files(join(SERVER, 'modules/auth'), /\.js$/),
      join(SERVER, 'http/security.js'),
      join(SERVER, 'http/middleware.js'),
    ]) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(
        /(?:AuthError|AppError|BusinessRuleError)\(\s*(?:\d+,\s*)?'([A-Z_]+)'/g,
      ))
        codes.add(m[1]);
      for (const m of text.matchAll(/limitHandler\(\s*'([A-Z_]+)'/g)) codes.add(m[1]);
    }
    codes.add('MFA_INVALID');
    const missing = [...codes].filter((c) => typeof en.errors[c] !== 'string');
    expect(missing).toEqual([]);
  });
});
