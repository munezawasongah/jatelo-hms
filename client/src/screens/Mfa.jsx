/** Second step of sign-in for accounts with two-factor authentication. */
import { useState } from 'preact/hooks';
import { t } from '../i18n/index.js';
import { Alert, Button, Field } from '../components/ui.jsx';
import { AuthLayout } from './AuthLayout.jsx';
import { completeMfa, cancelMfa } from '../state/session.js';

export function Mfa() {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const valid = useRecovery
    ? /^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(code.trim().toUpperCase())
    : /^\d{6}$/.test(code.trim());

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await completeMfa(
        useRecovery ? { recoveryCode: code.trim().toUpperCase() } : { code: code.trim() },
      );
    } catch (err) {
      setError(err);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title={t('mfa.title')}>
      <p class="muted">{useRecovery ? t('mfa.recoveryHelp') : t('mfa.help')}</p>
      <form onSubmit={submit} noValidate>
        <Alert error={error} />
        <Field
          key={useRecovery ? 'r' : 'c'}
          label={useRecovery ? t('mfa.recoveryCode') : t('mfa.code')}
          value={code}
          onInput={setCode}
          inputmode={useRecovery ? 'text' : 'numeric'}
          autocomplete="one-time-code"
          maxlength={useRecovery ? 11 : 6}
          autofocus
          required
        />
        <Button type="submit" class="block" busy={busy} disabled={!valid}>
          {t('mfa.submit')}
        </Button>
      </form>
      <div class="row" style={{ justifyContent: 'space-between', marginTop: '1rem' }}>
        <button
          type="button"
          class="linklike"
          onClick={() => {
            setUseRecovery(!useRecovery);
            setCode('');
            setError(null);
          }}
        >
          {useRecovery ? t('mfa.useCode') : t('mfa.useRecovery')}
        </button>
        <button type="button" class="linklike" onClick={cancelMfa}>
          {t('common.back')}
        </button>
      </div>
    </AuthLayout>
  );
}
