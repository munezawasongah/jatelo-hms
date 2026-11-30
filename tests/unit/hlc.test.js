import { describe, it, expect } from 'vitest';
import {
  HybridLogicalClock,
  HlcDriftError,
  formatHlc,
  parseHlc,
  compareHlc,
  isHlc,
} from '../../shared/sync/hlc.js';

/** A controllable fake wall clock. */
function fakeClock(start) {
  let t = start;
  const now = () => t;
  now.set = (v) => (t = v);
  now.add = (d) => (t += d);
  return now;
}

const T0 = Date.UTC(2026, 10, 30, 9, 0, 0);

describe('HLC format', () => {
  it('round-trips and sorts lexicographically', () => {
    const s = formatHlc({ ms: T0, counter: 35, node: 'KSM01-D07' });
    expect(isHlc(s)).toBe(true);
    expect(parseHlc(s)).toEqual({ ms: T0, counter: 35, node: 'KSM01-D07' });
    const a = formatHlc({ ms: T0, counter: 9, node: 'A' });
    const b = formatHlc({ ms: T0, counter: 10, node: 'A' });
    const c = formatHlc({ ms: T0 + 1, counter: 0, node: 'A' });
    expect([c, b, a].sort()).toEqual([a, b, c]);
    expect(compareHlc(a, b)).toBe(-1);
  });

  it('rejects malformed stamps and node ids', () => {
    expect(() => parseHlc('garbage')).toThrow(TypeError);
    expect(() => new HybridLogicalClock({ nodeId: 'bad:id' })).toThrow(TypeError);
  });
});

describe('HybridLogicalClock', () => {
  it('follows wall time and stays monotonic within a millisecond', () => {
    const now = fakeClock(T0);
    const clock = new HybridLogicalClock({ nodeId: 'N1', now });
    const a = clock.tick();
    const b = clock.tick();
    now.add(5);
    const c = clock.tick();
    expect(parseHlc(a).ms).toBe(T0);
    expect(b > a && c > b).toBe(true);
    expect(parseHlc(c)).toMatchObject({ ms: T0 + 5, counter: 0 });
  });

  it('never goes backwards when the PC clock is set back', () => {
    const now = fakeClock(T0);
    const clock = new HybridLogicalClock({ nodeId: 'N1', now });
    const a = clock.tick();
    now.set(T0 - 3_600_000); // someone sets the clock back an hour
    const b = clock.tick();
    expect(b > a).toBe(true);
  });

  it('orders a receive after the remote event even when the local clock is behind', () => {
    const fastNow = fakeClock(T0 + 60_000);
    const slowNow = fakeClock(T0);
    const fast = new HybridLogicalClock({ nodeId: 'FAST', now: fastNow });
    const slow = new HybridLogicalClock({ nodeId: 'SLOW', now: slowNow });

    const remote = fast.tick();
    const received = slow.receive(remote);
    const nextLocal = slow.tick();
    expect(received > remote).toBe(true);
    expect(nextLocal > received).toBe(true);
  });

  it('resumes from a persisted stamp after restart', () => {
    const now = fakeClock(T0);
    const first = new HybridLogicalClock({ nodeId: 'N1', now });
    first.tick();
    const last = first.tick();
    now.set(T0 - 10_000); // restarted with a wrong clock
    const restarted = new HybridLogicalClock({ nodeId: 'N1', now, last });
    expect(restarted.tick() > last).toBe(true);
  });

  it('rejects stamps from a device whose clock is too far ahead', () => {
    const local = new HybridLogicalClock({ nodeId: 'L', now: fakeClock(T0), maxDriftMs: 60_000 });
    const future = formatHlc({ ms: T0 + 2 * 86_400_000, counter: 0, node: 'R' });
    expect(() => local.receive(future)).toThrow(HlcDriftError);
    // and the local clock was NOT dragged forward
    expect(parseHlc(local.current()).ms).toBeLessThanOrEqual(T0);
  });

  it('gives a total order across many nodes with skewed clocks (simulation)', () => {
    const nodes = ['A', 'B', 'C', 'D'].map((id, i) => {
      const now = fakeClock(T0 + i * 1500 - 2000); // up to ±2s skew
      return { now, clock: new HybridLogicalClock({ nodeId: id, now }) };
    });
    const causal = [];
    let last = null;
    for (let step = 0; step < 2000; step += 1) {
      const n = nodes[step % nodes.length];
      n.now.add(step % 3);
      const stamp = last ? n.clock.receive(last) : n.clock.tick();
      causal.push(stamp);
      last = stamp;
    }
    for (let i = 1; i < causal.length; i += 1) expect(causal[i] > causal[i - 1]).toBe(true);
    expect(new Set(causal).size).toBe(causal.length);
  });
});
