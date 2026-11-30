/**
 * Registers the service worker (offline app shell) and offers to reload when a new version
 * of the app has been downloaded. Never reloads on its own: someone may be mid-entry.
 */
import { signal } from '@preact/signals';
import { registerSW } from 'virtual:pwa-register';
import { t } from '../i18n/index.js';
import { Button } from './ui.jsx';

const needRefresh = signal(false);
const offlineReady = signal(false);
let update = null;

export function startServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  update = registerSW({
    immediate: true,
    onNeedRefresh: () => {
      needRefresh.value = true;
    },
    onOfflineReady: () => {
      offlineReady.value = true;
      setTimeout(() => {
        offlineReady.value = false;
      }, 6000);
    },
    // Check for a new version every hour while the app stays open.
    onRegisteredSW: (_url, reg) => reg && setInterval(() => reg.update(), 60 * 60_000),
  });
}

export function UpdatePrompt() {
  if (!needRefresh.value && !offlineReady.value) return null;
  return (
    <div class="toast card" role="status" aria-live="polite">
      {needRefresh.value ? (
        <div>
          <p style={{ marginTop: 0 }}>{t('update.available')}</p>
          <div class="row">
            <Button onClick={() => update?.(true)}>{t('update.reload')}</Button>
            <Button class="secondary" onClick={() => (needRefresh.value = false)}>
              {t('update.later')}
            </Button>
          </div>
        </div>
      ) : (
        <p style={{ margin: 0 }}>{t('update.offlineReady')}</p>
      )}
    </div>
  );
}
