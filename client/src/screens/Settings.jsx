/**
 * Personal settings:
 *   /settings           language and theme
 *   /settings/security  password, PIN quick-switch, two-factor sign-in, sign out everywhere
 *   /settings/device    register this PC/tablet (for PIN switching) and remove saved data
 */
import { useState } from 'preact/hooks';
import { renderSVG } from 'uqr';
import { DEVICE_KINDS } from '@jatelo-hms/shared/schemas/tenancy';
import { t, locale, LANGUAGES, formatDateTime } from '../i18n/index.js';
import { Alert, Button, Field, SelectField, Icon } from '../components/ui.jsx';
import { theme, setTheme, THEMES } from '../state/prefs.js';
import { path, linkTo } from '../state/router.js';
import { online } from '../state/net.js';
import {
  session,
  device,
  can,
  isOffline,
  rememberLocale,
  setPin,
  mfaSetup,
  mfaConfirm,
  mfaDisable,
  registerDevice,
  forgetDevice,
  forgetMeOnThisDevice,
  logout,
} from '../state/session.js';
import { PasswordForm } from './ChangePassword.jsx';

const TABS = [
  { path: '/settings', label: 'settings.tabs.preferences' },
  { path: '/settings/security', label: 'settings.tabs.security' },
  { path: '/settings/device', label: 'settings.tabs.device' },
];

export function Settings() {
  const tab = TABS.find((x) => x.path === path.value) ?? TABS[0];
  return (
    <div>
      <h1>{t('nav.settings')}</h1>
      <nav class="tabs" aria-label={t('nav.settings')}>
        {TABS.map((x) => (
          <a
            key={x.path}
            href={x.path}
            onClick={linkTo(x.path)}
            aria-current={x === tab ? 'page' : undefined}
          >
            {t(x.label)}
          </a>
        ))}
      </nav>
      {tab.path === '/settings' && <Preferences />}
      {tab.path === '/settings/security' && <Security />}
      {tab.path === '/settings/device' && <DeviceSettings />}
    </div>
  );
}

/** Online-only actions say so instead of failing when the server is out of reach. */
function NeedsServer({ children }) {
  if (isOffline.value || !online.value)
    return <Alert kind="warning">{t('settings.needsServer')}</Alert>;
  return children;
}

function Preferences() {
  return (
    <div class="grid">
      <section class="card">
        <h2>{t('settings.language')}</h2>
        <SelectField
          label={t('settings.language')}
          value={locale.value}
          onChange={rememberLocale}
          options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
          hint={t('settings.languageHint')}
        />
      </section>
      <section class="card">
        <h2>{t('settings.theme')}</h2>
        <SelectField
          label={t('settings.theme')}
          value={theme.value}
          onChange={setTheme}
          options={THEMES.map((v) => ({ value: v, label: t(`settings.themes.${v}`) }))}
          hint={t('settings.themeHint')}
        />
      </section>
    </div>
  );
}

function Security() {
  return (
    <div class="grid" style={{ alignItems: 'start' }}>
      <section class="card">
        <h2>
          <Icon name="key" /> {t('password.title')}
        </h2>
        <NeedsServer>
          <PasswordForm />
        </NeedsServer>
      </section>
      <section class="card">
        <h2>
          <Icon name="lock" /> {t('pin.settingsTitle')}
        </h2>
        <NeedsServer>
          <PinSettings />
        </NeedsServer>
      </section>
      <section class="card">
        <h2>
          <Icon name="shield" /> {t('mfa.settingsTitle')}
        </h2>
        <NeedsServer>
          <MfaSettings />
        </NeedsServer>
      </section>
      <section class="card">
        <h2>
          <Icon name="logout" /> {t('settings.sessions')}
        </h2>
        <p class="muted">{t('settings.signOutEverywhereHelp')}</p>
        <NeedsServer>
          <Button class="secondary" onClick={() => logout({ everywhere: true })}>
            {t('menu.signOutEverywhere')}
          </Button>
        </NeedsServer>
      </section>
    </div>
  );
}

function PinSettings() {
  const [password, setPassword] = useState('');
  const [pin, setPinValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const user = session.value.user;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await setPin({ password, pin });
      setPassword('');
      setPinValue('');
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <p class="muted">
        {user.hasPin
          ? t('pin.isSet', { date: user.pinSetAt ? formatDateTime(user.pinSetAt) : '' })
          : t('pin.help')}
      </p>
      {!device.value && <Alert kind="info">{t('pin.needsDevice')}</Alert>}
      <Alert error={error} />
      {done && <Alert kind="success">{t('pin.saved')}</Alert>}
      <Field
        label={t('login.password')}
        type="password"
        value={password}
        onInput={setPassword}
        autocomplete="current-password"
      />
      <Field
        label={user.hasPin ? t('pin.newPin') : t('pin.pin')}
        type="password"
        inputmode="numeric"
        value={pin}
        onInput={(v) => setPinValue(v.replace(/\D/g, '').slice(0, 6))}
        hint={t('pin.rules')}
        autocomplete="off"
      />
      <Button type="submit" busy={busy} disabled={!password || !/^\d{4,6}$/.test(pin)}>
        {user.hasPin ? t('pin.change') : t('pin.set')}
      </Button>
    </form>
  );
}

function MfaSettings() {
  const user = session.value.user;
  const [setup, setSetup] = useState(null);
  const [codes, setCodes] = useState(null);
  const [code, setCode] = useState('');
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

  if (codes) {
    return (
      <div>
        <Alert kind="success">{t('mfa.enabled')}</Alert>
        <p>
          <strong>{t('mfa.saveCodes')}</strong>
        </p>
        <div class="codes" aria-label={t('mfa.recoveryCodes')}>
          {codes.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <div class="row" style={{ marginTop: '1rem' }}>
          <Button class="secondary" onClick={() => globalThis.print()}>
            {t('common.print')}
          </Button>
          <Button onClick={() => setCodes(null)}>{t('mfa.savedCodes')}</Button>
        </div>
      </div>
    );
  }

  if (user.mfaEnabled) {
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await mfaDisable({ password, code });
            setPassword('');
            setCode('');
          });
        }}
      >
        <Alert kind="success">{t('mfa.isOn')}</Alert>
        <p class="muted">{t('mfa.disableHelp')}</p>
        <Alert error={error} />
        <Field
          label={t('login.password')}
          type="password"
          value={password}
          onInput={setPassword}
          autocomplete="current-password"
        />
        <Field
          label={t('mfa.code')}
          value={code}
          onInput={setCode}
          inputmode="numeric"
          maxlength={6}
          autocomplete="one-time-code"
        />
        <Button
          type="submit"
          class="danger"
          busy={busy}
          disabled={!password || !/^\d{6}$/.test(code)}
        >
          {t('mfa.disable')}
        </Button>
      </form>
    );
  }

  if (setup) {
    const svg = renderSVG(setup.otpauthUrl, { border: 1 });
    const qr = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    return (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            setCodes(await mfaConfirm(code.trim()));
            setSetup(null);
            setCode('');
          });
        }}
      >
        <ol style={{ paddingLeft: '1.2rem' }}>
          <li>{t('mfa.step1')}</li>
          <li>{t('mfa.step2')}</li>
        </ol>
        <img class="qr" src={qr} alt={t('mfa.qrAlt')} />
        <p class="muted" style={{ fontSize: '0.85rem' }}>
          {t('mfa.manual')}{' '}
          <span class="mono" style={{ overflowWrap: 'anywhere' }}>
            {setup.secret}
          </span>
        </p>
        <Alert error={error} />
        <Field
          label={t('mfa.code')}
          value={code}
          onInput={setCode}
          inputmode="numeric"
          maxlength={6}
          autocomplete="one-time-code"
        />
        <div class="row">
          <Button type="submit" busy={busy} disabled={!/^\d{6}$/.test(code.trim())}>
            {t('mfa.confirm')}
          </Button>
          <Button class="secondary" onClick={() => setSetup(null)}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div>
      <p class="muted">{t('mfa.offHelp')}</p>
      <Alert error={error} />
      <Button busy={busy} onClick={() => run(async () => setSetup(await mfaSetup()))}>
        {t('mfa.enable')}
      </Button>
    </div>
  );
}

function DeviceSettings() {
  const s = session.value;
  const [name, setName] = useState('');
  const [kind, setKind] = useState('workstation');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const canRegister = can('admin.devices_manage');
  const kinds = DEVICE_KINDS.filter((k) => k !== 'local_server');

  const register = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await registerDevice({ name: name.trim(), kind });
      setDone(true);
      setName('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="grid" style={{ alignItems: 'start' }}>
      <section class="card">
        <h2>
          <Icon name="device" /> {t('device.title')}
        </h2>
        {done && <Alert kind="success">{t('device.registered')}</Alert>}
        {device.value ? (
          <div>
            <dl class="facts">
              <dt>{t('device.name')}</dt>
              <dd>{device.value.name}</dd>
              <dt>{t('device.code')}</dt>
              <dd class="mono">{device.value.code}</dd>
              <dt>{t('device.kind')}</dt>
              <dd>{t(`device.kinds.${device.value.kind}`)}</dd>
              <dt>{t('home.facilityCode')}</dt>
              <dd class="mono">{device.value.facilityCode}</dd>
            </dl>
            <p class="muted">{t('device.forgetHelp')}</p>
            <Button class="secondary" onClick={() => forgetDevice()}>
              {t('device.forget')}
            </Button>
          </div>
        ) : canRegister ? (
          <NeedsServer>
            <form onSubmit={register} noValidate>
              <p class="muted">{t('device.registerHelp', { facility: s.facility?.name ?? '' })}</p>
              <Alert error={error} />
              <Field
                label={t('device.name')}
                value={name}
                onInput={setName}
                hint={t('device.nameHint')}
                maxlength={120}
              />
              <SelectField
                label={t('device.kind')}
                value={kind}
                onChange={setKind}
                options={kinds.map((k) => ({ value: k, label: t(`device.kinds.${k}`) }))}
              />
              <Button type="submit" busy={busy} disabled={name.trim().length < 2}>
                {t('device.register')}
              </Button>
            </form>
          </NeedsServer>
        ) : (
          <Alert kind="info">{t('device.askAdmin')}</Alert>
        )}
      </section>
      <section class="card">
        <h2>
          <Icon name="user" /> {t('device.myData')}
        </h2>
        <p class="muted">{t('device.myDataHelp')}</p>
        <Button class="danger" onClick={() => forgetMeOnThisDevice()}>
          {t('device.forgetMe')}
        </Button>
      </section>
    </div>
  );
}
