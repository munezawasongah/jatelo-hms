/**
 * Symmetric encryption for sensitive columns (2FA secrets, integration credentials):
 * AES-256-GCM with a random 96-bit IV, authenticated, versioned output "v1.<iv>.<tag>.<data>".
 *
 * The key is DATA_ENCRYPTION_KEY (32 bytes, base64). Production refuses to start without it
 * (see config). In development/test a fixed, clearly-insecure key is used so the app runs
 * out of the box — never with real patient data.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  timingSafeEqual,
} from 'node:crypto';

const DEV_KEY = createHash('sha256').update('hms-insecure-development-key').digest();

/** @param {{ isProduction: boolean, auth: { dataEncryptionKey: string } }} config */
export function encryptionKeyFrom(config) {
  const raw = config.auth.dataEncryptionKey;
  if (raw) {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must decode to 32 bytes');
    return key;
  }
  if (config.isProduction) throw new Error('DATA_ENCRYPTION_KEY is required in production');
  return DEV_KEY;
}

/**
 * @param {Buffer} key
 * @param {string} plaintext
 * @param {string} [aad] binds the ciphertext to its context (e.g. the user id)
 */
export function encrypt(key, plaintext, aad = '') {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const b = (x) => x.toString('base64url');
  return `v1.${b(iv)}.${b(cipher.getAuthTag())}.${b(data)}`;
}

/**
 * @param {Buffer} key
 * @param {string} payload
 * @param {string} [aad]
 */
export function decrypt(key, payload, aad = '') {
  const [v, iv, tag, data] = String(payload).split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unsupported ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

/** SHA-256 hex digest (for storing refresh tokens and recovery codes). */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Constant-time comparison of two strings. */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Cryptographically random URL-safe token. */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}
