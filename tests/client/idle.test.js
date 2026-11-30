/** Idle lock timer: activity postpones it, activity in another tab counts too. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { watchIdle } from '../../client/src/lib/idle.js';

afterEach(() => vi.useRealTimers());

describe('idle lock', () => {
  it('fires after the idle time and is postponed by activity', () => {
    vi.useFakeTimers();
    const target = new EventTarget();
    const onIdle = vi.fn();
    const stop = watchIdle(10, onIdle, { target });
    vi.advanceTimersByTime(9 * 60_000);
    target.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(9 * 60_000);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    stop();
  });

  it('counts activity from other tabs and stops cleanly', () => {
    vi.useFakeTimers();
    const target = new EventTarget();
    const channel = new EventTarget();
    channel.postMessage = vi.fn();
    const onIdle = vi.fn();
    const stop = watchIdle(1, onIdle, { target, channel });
    vi.advanceTimersByTime(50_000);
    channel.dispatchEvent(new MessageEvent('message', { data: { type: 'activity' } }));
    vi.advanceTimersByTime(50_000);
    expect(onIdle).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('pointerdown'));
    expect(channel.postMessage).toHaveBeenCalledWith({ type: 'activity' });
    stop();
    vi.advanceTimersByTime(5 * 60_000);
    expect(onIdle).not.toHaveBeenCalled();
  });
});
