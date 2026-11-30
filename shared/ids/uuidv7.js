/**
 * UUID version 7 (RFC 9562): 48-bit Unix-millisecond timestamp + version + 12-bit counter
 * + variant + 62 random bits.
 *
 * Why v7: IDs are generated on the client (offline-safe, never collide across facilities),
 * and because they are time-ordered, new rows append to the end of database indexes,
 * which keeps inserts and lookups fast at millions of records.
 *
 * Monotonic: IDs generated in the same millisecond on the same device still sort in
 * generation order (RFC 9562 §6.2, method 1 — fixed-length counter in rand_a). If the
 * system clock goes backwards, the last timestamp is reused so ordering never regresses.
 *
 * Works in Node.js 19+ and every modern browser (uses globalThis.crypto).
 */

const MAX_COUNTER = 0xfff;
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

let lastMs = -1;
let counter = 0;

/**
 * Generate a new UUIDv7 string.
 * @param {number} [nowMs] override the clock (tests only)
 * @returns {string}
 */
export function uuidv7(nowMs = Date.now()) {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  let ms = Math.floor(nowMs);
  if (ms <= lastMs) {
    // Same millisecond, or the clock moved backwards: keep the last timestamp, bump counter.
    ms = lastMs;
    counter += 1;
    if (counter > MAX_COUNTER) {
      // Counter exhausted within one millisecond: borrow the next millisecond.
      ms = lastMs + 1;
      counter = bytes[7] & 0x7f;
    }
  } else {
    // New millisecond: random counter start with headroom (top bit clear) for increments.
    counter = ((bytes[6] & 0x07) << 8) | bytes[7];
  }
  lastMs = ms;

  let t = ms;
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = t % 256;
    t = Math.floor(t / 256);
  }
  bytes[6] = 0x70 | ((counter >> 8) & 0x0f);
  bytes[7] = counter & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  let s = '';
  for (let i = 0; i < 16; i += 1) {
    s += HEX[bytes[i]];
    if (i === 3 || i === 5 || i === 7 || i === 9) s += '-';
  }
  return s;
}

/**
 * @param {unknown} value
 * @returns {boolean} true if value is a well-formed UUIDv7 string
 */
export function isUuidV7(value) {
  return typeof value === 'string' && UUID_V7_RE.test(value);
}

/**
 * Extract the creation time embedded in a UUIDv7.
 * @param {string} id
 * @returns {number} Unix milliseconds
 */
export function uuidv7Timestamp(id) {
  if (!isUuidV7(id)) throw new TypeError(`Not a UUIDv7: ${id}`);
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}
