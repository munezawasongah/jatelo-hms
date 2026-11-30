/**
 * Password change. Shown on its own (and nothing else is reachable) when an account must
 * change its password; also used from Settings.
 */
import { useState } from 'preact/hooks';
import { PASSWORD_MIN } from '@jatelo-hms/shared/schemas/auth';
import { t } from '../i18n/index.js';
import { Alert, Button, Field } from '../components/ui.jsx';
import { AuthLayout } from './AuthLayout.jsx';
import { changePassword, logout, session } from '../state/session.js';

export function PasswordForm({ onDone }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  const mismatch = again.length > 0 && next !== again;
  const tooShort = next.length > 0 && next.length < PASSWORD_MIN;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await changePassword({ currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setAgain('');
      setDone(true);
      onDone?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <Alert error={error} />
      {done && <Alert kind="success">{t('password.changed')}</Alert>}
      <Field
        label={t('password.current')}
        type="password"
        value={current}
        onInput={setCurrent}
        autocomplete="current-password"
        required
      />
      <Field
        label={t('password.new')}
        type="password"
        value={next}
        onInput={setNext}
        autocomplete="new-password"
        hint={t('password.rules', { min: PASSWORD_MIN })}
        error={tooShort ? t('password.tooShort', { min: PASSWORD_MIN }) : null}
        required
      />
      <Field
        label={t('password.repeat')}
        type="password"
        value={again}
        onInput={setAgain}
        autocomplete="new-password"
        error={mismatch ? t('password.mismatch') : null}
        required
      />
      <Button
        type="submit"
        busy={busy}
        disabled={!current || next.length < PASSWORD_MIN || next !== again}
      >
        {t('password.submit')}
      </Button>
    </form>
  );
}

export function ChangePassword() {
  return (
    <AuthLayout title={t('password.mustChangeTitle')}>
      <p class="muted">
        {t('password.mustChangeHelp', { name: session.value?.user.fullName ?? '' })}
      </p>
      <PasswordForm />
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <button type="button" class="linklike" onClick={() => logout()}>
          {t('menu.signOut')}
        </button>
      </p>
    </AuthLayout>
  );
}
