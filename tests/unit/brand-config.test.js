import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import brand, { copyrightLine } from '../../shared/brand.config.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('brand config', () => {
  it('has all required fields', () => {
    expect(brand.productName).toBeTruthy();
    expect(brand.shortName.length).toBeLessThanOrEqual(12);
    expect(brand.productSlug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(brand.tagline.en).toBeTruthy();
    expect(brand.tagline.sw).toBeTruthy();
    expect(brand.vendor.name).toBeTruthy();
    expect(brand.supportedLocales).toContain(brand.defaultLocale);
    for (const c of Object.values(brand.colors)) expect(c).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it('is frozen so nothing can change it at runtime', () => {
    expect(Object.isFrozen(brand)).toBe(true);
    expect(Object.isFrozen(brand.vendor)).toBe(true);
    expect(Object.isFrozen(brand.colors)).toBe(true);
    expect(Object.isFrozen(brand.assets)).toBe(true);
  });

  it('builds a copyright line with a year range', () => {
    expect(copyrightLine(brand.copyrightStartYear)).toContain(`${brand.copyrightStartYear} `);
    expect(copyrightLine(brand.copyrightStartYear + 3)).toContain(
      `${brand.copyrightStartYear}–${brand.copyrightStartYear + 3}`,
    );
  });

  it('product name is not hard-coded anywhere outside brand.config.js', () => {
    const scanDirs = ['shared', 'server', 'client', 'desktop', 'installer'];
    const skipDirs = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'release']);
    const exts = /\.(js|jsx|mjs|cjs|html|css|json|iss|yml|yaml)$/;
    const offenders = [];

    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (skipDirs.has(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (exts.test(name) && !full.endsWith(`shared${sep}brand.config.js`)) {
          if (readFileSync(full, 'utf8').includes(brand.productName)) {
            offenders.push(relative(ROOT, full));
          }
        }
      }
    };
    scanDirs.forEach((d) => walk(join(ROOT, d)));
    expect(offenders, `Use shared/brand.config.js instead of hard-coding the name`).toEqual([]);
  });
});
