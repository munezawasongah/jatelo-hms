import { describe, it, expect } from 'vitest';
import { uuidv7, isUuidV7, uuidv7Timestamp } from '../../shared/ids/uuidv7.js';

describe('uuidv7', () => {
  it('produces RFC 9562 version-7 UUIDs', () => {
    const id = uuidv7();
    expect(isUuidV7(id)).toBe(true);
    expect(id[14]).toBe('7');
    expect('89ab').toContain(id[19]);
  });

  it('embeds the creation timestamp', () => {
    // Ahead of the real clock, so it is always after every earlier call in this file.
    const t = Date.now() + 3_600_000 + 123;
    expect(uuidv7Timestamp(uuidv7(t))).toBe(t);
  });

  it('is unique and strictly increasing across 50,000 rapid calls', () => {
    const ids = Array.from({ length: 50_000 }, () => uuidv7());
    expect(new Set(ids).size).toBe(ids.length);
    // One assertion over the whole run (not 50,000 separate ones): keeps the test fast.
    const outOfOrder = ids.findIndex((id, i) => i > 0 && id <= ids[i - 1]);
    expect(outOfOrder).toBe(-1);
  });

  it('never goes backwards when the system clock jumps back', () => {
    const now = Date.now() + 20_000_000;
    const a = uuidv7(now);
    const b = uuidv7(now - 60_000); // clock moved back one minute
    const c = uuidv7(now - 60_000);
    expect(b > a).toBe(true);
    expect(c > b).toBe(true);
  });

  it('rejects invalid ids', () => {
    expect(isUuidV7('not-a-uuid')).toBe(false);
    expect(isUuidV7('123e4567-e89b-42d3-a456-426614174000')).toBe(false); // v4
    expect(() => uuidv7Timestamp('nope')).toThrow(TypeError);
  });
});
