/** Minimal client-side router: the current path as a signal, history-aware. */
import { signal } from '@preact/signals';

export const path = signal(globalThis.location?.pathname ?? '/');

export function navigate(to, { replace = false } = {}) {
  if (to === path.value) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  path.value = to;
  globalThis.scrollTo?.(0, 0);
}

globalThis.addEventListener?.('popstate', () => {
  path.value = location.pathname;
});

/** onClick handler for in-app links, so they do not reload the page. */
export function linkTo(to) {
  return (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    navigate(to);
  };
}
