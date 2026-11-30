/**
 * Password and PIN hashing (argon2id, OWASP-recommended parameters) and the password policy.
 *
 * Policy (NIST SP 800-63B style — length and blocklists rather than forced symbols):
 *  - 10 to 128 characters
 *  - not a commonly used / easily guessed password
 *  - must not contain the username or a part of the person's name
 *  - not one of the user's last 5 passwords
 */
import argon2 from 'argon2';
import { PASSWORD_MIN, PASSWORD_MAX } from '@jatelo-hms/shared/schemas/auth';

// OWASP Password Storage Cheat Sheet: argon2id, m=19 MiB, t=2, p=1.
// Fast enough on low-spec hospital PCs (~50 ms), slow enough to resist cracking.
const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const PASSWORD_HISTORY_DEPTH = 5;

/** @param {string} secret */
export function hashSecret(secret) {
  return argon2.hash(secret, ARGON);
}

/**
 * @param {string} hash
 * @param {string} secret
 */
export async function verifySecret(hash, secret) {
  if (!hash) return false;
  try {
    return await argon2.verify(hash, secret);
  } catch {
    return false;
  }
}

/** True if the stored hash uses weaker parameters than today's and should be re-hashed. */
export function needsRehash(hash) {
  try {
    return argon2.needsRehash(hash, ARGON);
  } catch {
    return true;
  }
}

/**
 * A pre-computed hash used to spend the same time when the username does not exist,
 * so attackers cannot discover valid usernames by timing the login response.
 */
let dummyHash;
export async function burnVerifyTime(secret) {
  dummyHash ??= await argon2.hash('timing-equaliser-not-a-password', ARGON);
  await verifySecret(dummyHash, secret);
}

// Most-used passwords worldwide plus common local patterns. Compared case-insensitively,
// and also after stripping trailing digits/symbols ("Password2026!" → "password").
const COMMON = new Set(
  `password passw0rd password1 password123 123456 1234567 12345678 123456789 1234567890
  0123456789 qwerty qwertyuiop qwerty123 asdfgh asdfghjkl zxcvbnm 111111 000000 123123
  abc123 abcd1234 iloveyou admin administrator welcome welcome1 letmein monkey dragon
  football baseball master sunshine princess shadow superman michael trustno1 secret
  changeme default login access hello freedom whatever starwars computer internet
  kenya kenya123 kenya2024 kenya2025 kenya2026 nairobi kisumu mombasa nakuru eldoret
  jesus jesus123 godisgood blessed amen hospital hospital1 doctor nurse clinic health
  medical pharmacy patient mpesa safaricom airtel jambo karibu asante mungu baraka
  lovely loveyou mypassword yourpassword p@ssw0rd p@ssword pa55word qazwsx 1q2w3e4r
  1qaz2wsx zaq12wsx q1w2e3r4 aaaaaa abcdef abcdefg abcdefgh 987654321 7777777 5555555`
    .split(/\s+/)
    .filter(Boolean),
);

function isCommon(pw) {
  const p = pw.toLowerCase();
  if (COMMON.has(p)) return true;
  const stripped = p.replace(/[\d\W_]+$/g, '');
  if (stripped.length >= 4 && COMMON.has(stripped)) return true;
  if (/^(.)\1+$/.test(p)) return true; // aaaaaaaaaa
  if (/^\d+$/.test(p) && p.length < 14) return true; // short all-digit
  return false;
}

/**
 * Check a proposed password. Returns a list of problems (empty = acceptable).
 * @param {string} password
 * @param {{ username?: string, fullName?: string }} [who]
 */
export function passwordProblems(password, { username = '', fullName = '' } = {}) {
  const problems = [];
  const pw = String(password ?? '');
  if (pw.length < PASSWORD_MIN) problems.push(`Use at least ${PASSWORD_MIN} characters`);
  if (pw.length > PASSWORD_MAX) problems.push(`Use at most ${PASSWORD_MAX} characters`);
  if (pw.trim() !== pw) problems.push('Do not start or end with a space');
  if (isCommon(pw)) problems.push('This password is too common or easy to guess');

  const lower = pw.toLowerCase();
  const parts = [username, ...String(fullName).split(/\s+/)]
    .map((s) => s.toLowerCase().trim())
    .filter((s) => s.length >= 3);
  if (parts.some((s) => lower.includes(s))) {
    problems.push('Do not include your username or name in your password');
  }
  return problems;
}
