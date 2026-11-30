/**
 * Calls onIdle after `minutes` without keyboard, mouse, touch or scroll activity.
 * Activity in any tab of the app counts, so working in one tab does not lock another.
 * @returns {() => void} stop watching
 */
export function watchIdle(minutes, onIdle, { channel, target = globalThis } = {}) {
  const ms = Math.max(1, minutes) * 60_000;
  let timer = null;
  let last = 0;
  const reset = (broadcast = true) => {
    clearTimeout(timer);
    timer = setTimeout(onIdle, ms);
    const now = Date.now();
    // Tell other tabs at most every 5 seconds.
    if (broadcast && channel && now - last > 5000) {
      last = now;
      channel.postMessage({ type: 'activity' });
    }
  };
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  const handler = () => reset();
  const listens = typeof target?.addEventListener === 'function';
  if (listens) {
    events.forEach((e) => target.addEventListener(e, handler, { passive: true, capture: true }));
  }
  const onMessage = (e) => e.data?.type === 'activity' && reset(false);
  channel?.addEventListener('message', onMessage);
  reset(false);
  return () => {
    clearTimeout(timer);
    if (listens) events.forEach((e) => target.removeEventListener(e, handler, { capture: true }));
    channel?.removeEventListener('message', onMessage);
  };
}
