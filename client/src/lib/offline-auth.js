/**
 * Offline sign-in credentials, using the browser's WebCrypto only.
 *
 * After a successful online sign-in the app derives 64 bytes from the password with
 * PBKDF2-SHA-256 (600,000 iterations, random 16-byte salt):
 *   - the first 32 bytes, hashed with SHA-256, are kept as the verifier;
 *   - the last 32 bytes are an AES-256-GCM key that encrypts the cached profile
 *     (user, roles, permissions).
 * The password itself is never stored. Without it the profile cannot be read, and checking
 * a guess costs the full 600,000 iterations.
 */

export const PBKDF2_ITERATIONS = 600_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      base,
      512,
    ),
  );
  const verifier = b64(await crypto.subtle.digest('SHA-256', bits.slice(0, 32)));
  const key = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  return { verifier, key };
}

/** Constant-time comparison of two equal-length strings. */
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * @param {string} password
 * @param {unknown} payload encrypted with the password-derived key
 * @param {{ iterations?: number }} [opts]
 */
export async function createCredential(password, payload, { iterations = PBKDF2_ITERATIONS } = {}) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const { verifier, key } = await derive(password, salt, iterations);
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(JSON.stringify(payload)),
  );
  return { salt: b64(salt), iv: b64(iv), iterations, verifier, data: b64(data) };
}

/**
 * Check a password against a stored credential.
 * @returns {Promise<unknown | null>} the decrypted payload, or null if the password is wrong
 */
export async function openCredential(cred, password) {
  if (!cred?.salt) return null;
  const { verifier, key } = await derive(password, unb64(cred.salt), cred.iterations);
  if (!same(verifier, cred.verifier)) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(cred.iv) },
      key,
      unb64(cred.data),
    );
    return JSON.parse(dec.decode(plain));
  } catch {
    return null;
  }
}

/** Read a JWT's claims without verifying it (the server verifies; the app only reads expiry). */
export function jwtClaims(token) {
  try {
    const part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(dec.decode(unb64(part + '='.repeat((4 - (part.length % 4)) % 4))));
  } catch {
    return null;
  }
}
