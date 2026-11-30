import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  hashSecret,
  verifySecret,
  passwordProblems,
  needsRehash,
} from '../../server/src/core/passwords.js';
import { encrypt, decrypt, sha256, safeEqual } from '../../server/src/core/crypto.js';
import { createTokenService, ttlSeconds } from '../../server/src/core/tokens.js';
import { generateTemporaryPassword } from '../../server/src/modules/users/service.js';
import { loadConfig } from '../../server/src/config/index.js';

describe('password hashing', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashSecret('Correct-Horse-Battery-9');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifySecret(h, 'Correct-Horse-Battery-9')).toBe(true);
    expect(await verifySecret(h, 'wrong')).toBe(false);
    expect(await verifySecret('', 'x')).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });
});

describe('password policy', () => {
  it('accepts a long, uncommon password', () => {
    expect(passwordProblems('Mvua ya Kisumu 2026', { username: 'akinyi' })).toEqual([]);
  });
  it('rejects short, common and personal passwords', () => {
    expect(passwordProblems('short1')).toContain('Use at least 10 characters');
    expect(passwordProblems('Password2026!').join()).toMatch(/too common/);
    expect(passwordProblems('kenya2026').join()).toMatch(/too common/);
    expect(passwordProblems('1234567890123').join()).toMatch(/too common/);
    expect(passwordProblems('akinyi-loves-tea', { username: 'akinyi' }).join()).toMatch(
      /username or name/,
    );
    expect(passwordProblems('ochieng was here 9', { fullName: 'Paul Ochieng' }).join()).toMatch(
      /username or name/,
    );
    expect(passwordProblems(' spaced password ').join()).toMatch(/space/);
  });
  it('generates temporary passwords that pass the policy', () => {
    for (let i = 0; i < 50; i += 1) {
      const p = generateTemporaryPassword();
      expect(p).toMatch(/^[A-Z][a-z]{3}-\d{4}-[A-Z][a-z]{3}-\d{4}$/);
      expect(passwordProblems(p)).toEqual([]);
    }
  });
});

describe('column encryption', () => {
  const key = randomBytes(32);
  it('round-trips and is bound to its context', () => {
    const c = encrypt(key, 'JBSWY3DPEHPK3PXP', 'user-1');
    expect(c.startsWith('v1.')).toBe(true);
    expect(decrypt(key, c, 'user-1')).toBe('JBSWY3DPEHPK3PXP');
    expect(() => decrypt(key, c, 'user-2')).toThrow();
    expect(() => decrypt(randomBytes(32), c, 'user-1')).toThrow();
    expect(encrypt(key, 'same', 'a')).not.toBe(encrypt(key, 'same', 'a')); // random IV
  });
  it('hashes and compares safely', () => {
    expect(sha256('x')).toHaveLength(64);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('tokens', () => {
  const config = loadConfig({
    APP_MODE: 'cloud',
    DATABASE_URL: 'postgres://x@y/z',
    JWT_ACCESS_SECRET: 'a'.repeat(40),
  });
  const t = createTokenService(config);

  it('parses durations', () => {
    expect(ttlSeconds('15m')).toBe(900);
    expect(ttlSeconds('7d')).toBe(604800);
  });

  it('signs and verifies access tokens; audiences are not interchangeable', async () => {
    const tok = await t.signAccess({
      userId: 'u1',
      orgId: 'o1',
      facilityId: 'f1',
      sessionId: 's1',
      authMethod: 'password',
    });
    const c = await t.verifyAccess(tok);
    expect(c).toMatchObject({
      sub: 'u1',
      org: 'o1',
      fac: 'f1',
      sid: 's1',
      pwc: false,
      amr: 'password',
    });
    await expect(t.verifyMfaTicket(tok)).rejects.toThrow(/Invalid token/);
    const mfa = await t.signMfaTicket({ userId: 'u1', facilityId: 'f1' });
    await expect(t.verifyAccess(mfa)).rejects.toThrow();
  });

  it('rejects tampered tokens and tokens from another key', async () => {
    const tok = await t.signAccess({
      userId: 'u1',
      orgId: 'o',
      facilityId: 'f',
      sessionId: 's',
      authMethod: 'pin',
    });
    const tampered = tok.slice(0, -3) + (tok.endsWith('AAA') ? 'BBB' : 'AAA');
    await expect(t.verifyAccess(tampered)).rejects.toThrow();
    const other = createTokenService(
      loadConfig({
        APP_MODE: 'cloud',
        DATABASE_URL: 'postgres://x@y/z',
        JWT_ACCESS_SECRET: 'b'.repeat(40),
      }),
    );
    await expect(other.verifyAccess(tok)).rejects.toThrow();
  });
});
