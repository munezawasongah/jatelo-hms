/**
 * Hybrid Logical Clock (Kulkarni et al., 2014).
 *
 * Every change in the system is stamped with an HLC. HLC stamps:
 *  - stay close to real wall-clock time (readable, usable in reports),
 *  - always increase on a node, even if its system clock jumps backwards,
 *  - respect causality across nodes: after a node receives a change, everything it
 *    writes next is ordered AFTER that change, even if its own clock is behind.
 *
 * This is what lets sync order edits correctly when hospital PCs have drifting clocks.
 *
 * Wire format (fixed width, so plain string comparison = correct ordering):
 *   "<15-digit ms>:<5-char base36 counter>:<node id>"
 *   e.g. "001764505200123:00000:KSM01-D07"
 *
 * A remote stamp too far in the future (beyond maxDriftMs) is rejected with
 * HlcDriftError instead of dragging this node's clock forward. The sync engine
 * surfaces that as a "device clock is wrong" alert so the PC's clock gets fixed.
 */

const MS_WIDTH = 15;
const COUNTER_WIDTH = 5;
const MAX_COUNTER = 36 ** COUNTER_WIDTH - 1;
const NODE_RE = /^[A-Za-z0-9_-]{1,40}$/;
const HLC_RE = /^(\d{15}):([0-9a-z]{5}):([A-Za-z0-9_-]{1,40})$/;

export const DEFAULT_MAX_DRIFT_MS = 5 * 60 * 1000;

export class HlcDriftError extends Error {
  /**
   * @param {number} remoteMs
   * @param {number} localMs
   * @param {number} maxDriftMs
   */
  constructor(remoteMs, localMs, maxDriftMs) {
    super(
      `Remote clock is ${remoteMs - localMs} ms ahead of this node (limit ${maxDriftMs} ms). ` +
        'Check the date and time on the sending device.',
    );
    this.name = 'HlcDriftError';
    this.remoteMs = remoteMs;
    this.localMs = localMs;
    this.driftMs = remoteMs - localMs;
  }
}

export class HlcOverflowError extends Error {
  constructor() {
    super('HLC logical counter overflow');
    this.name = 'HlcOverflowError';
  }
}

/**
 * @typedef {{ ms: number, counter: number, node: string }} HlcParts
 */

/**
 * @param {HlcParts} p
 * @returns {string}
 */
export function formatHlc({ ms, counter, node }) {
  return `${String(ms).padStart(MS_WIDTH, '0')}:${counter
    .toString(36)
    .padStart(COUNTER_WIDTH, '0')}:${node}`;
}

/**
 * @param {string} stamp
 * @returns {HlcParts}
 */
export function parseHlc(stamp) {
  const m = typeof stamp === 'string' ? HLC_RE.exec(stamp) : null;
  if (!m) throw new TypeError(`Invalid HLC stamp: ${stamp}`);
  return { ms: Number(m[1]), counter: parseInt(m[2], 36), node: m[3] };
}

/** @param {unknown} stamp */
export function isHlc(stamp) {
  return typeof stamp === 'string' && HLC_RE.test(stamp);
}

/**
 * Total order of stamps: -1, 0 or 1. Ties on time+counter are broken by node id.
 * @param {string} a
 * @param {string} b
 */
export function compareHlc(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class HybridLogicalClock {
  /**
   * @param {{ nodeId: string, now?: () => number, maxDriftMs?: number, last?: string }} opts
   *   nodeId: unique per device (e.g. "KSM01-D07").
   *   last:   the highest stamp this node has persisted, so the clock never goes back after a restart.
   */
  constructor({ nodeId, now = () => Date.now(), maxDriftMs = DEFAULT_MAX_DRIFT_MS, last }) {
    if (!NODE_RE.test(nodeId ?? '')) {
      throw new TypeError(`Invalid HLC node id "${nodeId}": use 1-40 letters, digits, _ or -`);
    }
    this.nodeId = nodeId;
    this.now = now;
    this.maxDriftMs = maxDriftMs;
    this.ms = 0;
    this.counter = 0;
    if (last) {
      const p = parseHlc(last);
      this.ms = p.ms;
      this.counter = p.counter;
    }
  }

  /** Stamp a local event (a write on this node). */
  tick() {
    const pt = Math.floor(this.now());
    if (pt > this.ms) {
      this.ms = pt;
      this.counter = 0;
    } else {
      this.#increment();
    }
    return this.current();
  }

  /**
   * Merge a stamp received from another node, then return a stamp for the receive event.
   * @param {string} remoteStamp
   */
  receive(remoteStamp) {
    const r = parseHlc(remoteStamp);
    const pt = Math.floor(this.now());
    if (r.ms - pt > this.maxDriftMs) throw new HlcDriftError(r.ms, pt, this.maxDriftMs);

    const maxMs = Math.max(this.ms, r.ms, pt);
    if (maxMs === this.ms && maxMs === r.ms) {
      this.counter = Math.max(this.counter, r.counter);
      this.#increment();
    } else if (maxMs === this.ms) {
      this.#increment();
    } else if (maxMs === r.ms) {
      this.ms = r.ms;
      this.counter = r.counter;
      this.#increment();
    } else {
      this.ms = pt;
      this.counter = 0;
    }
    return this.current();
  }

  /** The latest stamp issued, without advancing the clock. */
  current() {
    return formatHlc({ ms: this.ms, counter: this.counter, node: this.nodeId });
  }

  #increment() {
    if (this.counter >= MAX_COUNTER) throw new HlcOverflowError();
    this.counter += 1;
  }
}
