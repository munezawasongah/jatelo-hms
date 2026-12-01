/**
 * Sign-in: password (online, or offline on this device), or PIN quick-switch for people
 * who recently signed in on this registered device.
 */
import { useState } from 'preact/hooks';
import { t } from '../i18n/index.js';
import { Alert, Button, Field, Avatar } from '../components/ui.jsx';
import { AuthLayout } from './AuthLayout.jsx';
import { online, server } from '../state/net.js';
import { login, pinLogin, facilityCode, device, pinAccounts, endReason } from '../state/session.js';
import { PinPad } from './PinPad.jsx';

const REASONS = {
  expired: 'info',
  signedOutElsewhere: 'info',
  signedOutEverywhere: 'success',
  lockFailures: 'warning',
};

export function Login() {
  const canPin = Boolean(device.value) && pinAccounts.value.length > 0 && online.value;
  const reason = endReason.value;
  // Until the person chooses, "Switch user" opens the PIN tiles (once they have loaded).
  const [choice, setMode] = useState(null);
  const mode = choice ?? (canPin && reason === 'switchUser' ? 'pin' : 'password');

  return (
    <AuthLayout title={mode === 'pin' ? t('pin.title') : t('login.title')}>
      {reason && REASONS[reason] && (
        <Alert kind={REASONS[reason]}>{t(`login.ended.${reason}`)}</Alert>
      )}
      {!online.value && <Alert kind="warning">{t('login.offlineNotice')}</Alert>}
      {mode === 'pin' && canPin ? (
        <PinSwitch onUsePassword={() => setMode('password')} />
      ) : (
        <PasswordForm onUsePin={canPin ? () => setMode('pin') : null} />
      )}
    </AuthLayout>
  );
}

function PasswordForm({ onUsePin }) {
  const fixedFacility = server.value?.mode === 'local' && server.value?.facilityCode;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [facility, setFacility] = useState(facilityCode.value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login({
        username: username.trim(),
        password,
        facility: fixedFacility ? server.value.facilityCode : facility,
      });
    } catch (err) {
      setError(err);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <Alert error={error} />
      {!fixedFacility && (
        <Field
          label={t('login.facility')}
          hint={t('login.facilityHint')}
          value={facility}
          onInput={(v) => setFacility(v.toUpperCase())}
          autocomplete="organization"
          autocapitalize="characters"
          maxlength={6}
          required
        />
      )}
      <Field
        label={t('login.username')}
        value={username}
        onInput={setUsername}
        autocomplete="username"
        autocapitalize="none"
        spellcheck={false}
        required
        autofocus
      />
      <Field
        label={t('login.password')}
        type="password"
        value={password}
        onInput={setPassword}
        autocomplete="current-password"
        required
      />
      <Button
        type="submit"
        class="block"
        busy={busy}
        disabled={!username.trim() || !password || (!fixedFacility && !facility)}
      >
        {online.value ? t('login.submit') : t('login.submitOffline')}
      </Button>
      {onUsePin && (
        <p style={{ textAlign: 'center', marginBottom: 0 }}>
          <button type="button" class="linklike" onClick={onUsePin}>
            {t('login.usePin')}
          </button>
        </p>
      )}
    </form>
  );
}

function PinSwitch({ onUsePassword }) {
  const [who, setWho] = useState(pinAccounts.value.length === 1 ? pinAccounts.value[0] : null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (pin) => {
    setBusy(true);
    setError(null);
    try {
      await pinLogin({ username: who.username, pin });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p class="muted">{t('pin.choose')}</p>
      <div class="tiles" role="group" aria-label={t('pin.choose')}>
        {pinAccounts.value.map((a) => (
          <button
            key={a.userId}
            type="button"
            class="tile"
            aria-pressed={who?.userId === a.userId}
            onClick={() => {
              setWho(a);
              setError(null);
            }}
          >
            <Avatar name={a.fullName} />
            <span class="who">{a.fullName}</span>
          </button>
        ))}
      </div>
      <Alert error={error} />
      {who && (
        <PinPad
          key={who.userId}
          label={t('pin.enterFor', { name: who.fullName })}
          busy={busy}
          onSubmit={submit}
        />
      )}
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <button type="button" class="linklike" onClick={onUsePassword}>
          {t('pin.usePassword')}
        </button>
      </p>
    </div>
  );
}
