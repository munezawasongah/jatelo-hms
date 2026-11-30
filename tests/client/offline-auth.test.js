/**
 * Offline sign-in credentials: derived with PBKDF2, profile sealed with AES-GCM.
 */
import { describe, it, expect } from 'vitest';
import {
  createCredential,
  openCredential,
  jwtClaims,
  PBKDF2_ITERATIONS,
} from '../../client/src/lib/offline-auth.js';

const FAST = { iterations: 1000 };

describe('offline credentials', () => {
  it('uses 600,000 PBKDF2 iterations by default', async () => {
    expect(PBKDF2_ITERATIONS).toBe(600_000);
    const c = await createCredential('Mvua ya Kisumu Leo 7', { a: 1 });
    expect(c.iterations).toBe(600_000);
  });

  it('opens with the right password and never stores it', async () => {
    const payload = { user: { id: 'u1', fullName: 'Atieno' }, permissions: ['patients.view'] };
    const c = await createCredential('Mvua ya Kisumu Leo 7', payload, FAST);
    expect(JSON.stringify(c)).not.toContain('Mvua');
    expect(JSON.stringify(c)).not.toContain('Atieno');
    expect(await openCredential(c, 'Mvua ya Kisumu Leo 7')).toEqual(payload);
  });

  it('refuses a wrong password and tampered data', async () => {
    const c = await createCredential('Mvua ya Kisumu Leo 7', { ok: true }, FAST);
    expect(await openCredential(c, 'mvua ya kisumu leo 7')).toBeNull();
    const flipped = Buffer.from(c.data, 'base64');
    flipped[0] ^= 1;
    expect(
      await openCredential({ ...c, data: flipped.toString('base64') }, 'Mvua ya Kisumu Leo 7'),
    ).toBeNull();
    expect(await openCredential(null, 'x')).toBeNull();
  });

  it('uses a fresh salt every time', async () => {
    const a = await createCredential('same password here', {}, FAST);
    const b = await createCredential('same password here', {}, FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.verifier).not.toBe(b.verifier);
  });

  it('reads JWT claims without verifying', () => {
    const body = Buffer.from(JSON.stringify({ sub: 'u1', exp: 1_900_000_000 })).toString(
      'base64url',
    );
    expect(jwtClaims(`x.${body}.y`)).toEqual({ sub: 'u1', exp: 1_900_000_000 });
    expect(jwtClaims('garbage')).toBeNull();
  });
});
