/**
 * Idle lock. Hides everything on screen; the same person unlocks with their password
 * (checked on this device, so it works offline) or their PIN (online, registered device).
 */
import { useState } from 'preact/hooks';
import { t } from '../i18n/index.js';
import { Alert, Avatar, Button, Field } from '../components/ui.jsx';
import { AuthLayout } from './AuthLayout.jsx';
import { PinPad } from './PinPad.jsx';
import { online } from '../state/net.js';
import {
  session,
  device,
  unlockWithPassword,
  unlockWithPin,
  switchUser,
} from '../state/session.js';

export function LockScreen() {
  const user = session.value.user;
  const pinPossible =
    user.hasPin && Boolean(device.value) && online.value && session.value.mode === 'online';
  const [usePin, setUsePin] = useState(pinPossible);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout class="lock-page">
      <Avatar name={user.fullName} />
      <h1>{user.fullName}</h1>
      <p class="muted">{t('lock.locked')}</p>
      <Alert error={error} />
      {usePin && pinPossible ? (
        <PinPad
          label={t('lock.enterPin')}
          busy={busy}
          onSubmit={(pin) => run(() => unlockWithPin(pin))}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await unlockWithPassword(password);
              setPassword('');
            });
          }}
          style={{ textAlign: 'left' }}
        >
          <input
            type="text"
            name="username"
            value={user.username}
            autocomplete="username"
            hidden
            readOnly
          />
          <Field
            label={t('login.password')}
            type="password"
            value={password}
            onInput={setPassword}
            autocomplete="current-password"
            autofocus
            required
          />
          <Button type="submit" class="block" busy={busy} disabled={!password}>
            {t('lock.unlock')}
          </Button>
        </form>
      )}
      <div class="row" style={{ justifyContent: 'center', marginTop: '1rem', gap: '1.5rem' }}>
        {pinPossible && (
          <button type="button" class="linklike" onClick={() => setUsePin(!usePin)}>
            {usePin ? t('pin.usePassword') : t('login.usePin')}
          </button>
        )}
        <button type="button" class="linklike" onClick={() => switchUser()}>
          {t('lock.someoneElse')}
        </button>
      </div>
    </AuthLayout>
  );
}
