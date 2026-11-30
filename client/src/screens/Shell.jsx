/**
 * Signed-in layout: top bar (facility, connection, language, theme, user menu), side
 * navigation, banners for offline work, clock problems and app updates, and the page.
 */
import { useState, useEffect, useRef } from 'preact/hooks';
import brand, { copyrightLine } from '@jatelo-hms/shared/brand';
import { t, roleName } from '../i18n/index.js';
import {
  Icon,
  Avatar,
  BrandMark,
  ThemeButton,
  LanguagePicker,
  Button,
  Alert,
  Field,
} from '../components/ui.jsx';
import { online, clockWarning, clockSkewMs } from '../state/net.js';
import { path, linkTo } from '../state/router.js';
import {
  session,
  isOffline,
  reconnectAvailable,
  lock,
  logout,
  switchUser,
  rememberLocale,
  reconnect,
} from '../state/session.js';

/** Pages in the side navigation. `permission` hides a page from people who cannot use it. */
export const NAV = [{ path: '/', icon: 'home', label: 'nav.home' }];
export const ACCOUNT_NAV = [{ path: '/settings', icon: 'settings', label: 'nav.settings' }];

export function Shell({ children }) {
  const [navOpen, setNavOpen] = useState(false);
  const s = session.value;
  const current = (p) => (p === '/' ? path.value === '/' : path.value.startsWith(p));

  useEffect(() => setNavOpen(false), [path.value]);

  const navLink = (item) => (
    <a
      key={item.path}
      href={item.path}
      onClick={linkTo(item.path)}
      aria-current={current(item.path) ? 'page' : undefined}
    >
      <Icon name={item.icon} />
      {t(item.label)}
    </a>
  );

  return (
    <div class="shell">
      <header class="topbar">
        <button
          type="button"
          class="btn ghost small menu-toggle"
          aria-label={t('nav.menu')}
          aria-expanded={navOpen}
          onClick={() => setNavOpen(!navOpen)}
        >
          <Icon name="menu" />
        </button>
        <a class="brand" href="/" onClick={linkTo('/')}>
          <BrandMark size={30} />
          <span>{brand.shortName}</span>
        </a>
        <span class="facility" title={s.facility?.name}>
          {s.facility?.name} {s.facility?.code ? `(${s.facility.code})` : ''}
        </span>
        <span class="spacer" />
        <span class={`badge ${online.value ? 'online' : 'offline'}`} role="status">
          <span class="dot" />
          {isOffline.value
            ? t('net.workingOffline')
            : online.value
              ? t('net.online')
              : t('net.offline')}
        </span>
        <ThemeButton />
        <UserMenu />
      </header>

      <aside class={`sidebar ${navOpen ? 'open' : ''}`} aria-label={t('nav.menu')}>
        <nav>
          {NAV.filter((i) => !i.permission || s.permissions.includes(i.permission)).map(navLink)}
          <div class="nav-label">{t('nav.account')}</div>
          {ACCOUNT_NAV.map(navLink)}
        </nav>
      </aside>

      <main class="main" id="main">
        {reconnectAvailable.value && <ReconnectBanner />}
        {isOffline.value && !online.value && (
          <div class="banner warning" role="status">
            <Icon name="alert" />
            {t('net.offlineBanner')}
          </div>
        )}
        {clockWarning.value && (
          <div class="banner warning" role="alert">
            <Icon name="alert" />
            {t('net.clockWrong', { minutes: Math.round(Math.abs(clockSkewMs.value) / 60_000) })}
          </div>
        )}
        <div class="content">{children}</div>
        <p class="footer">{copyrightLine()}</p>
      </main>
    </div>
  );
}

function UserMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const s = session.value;

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === 'keydown' && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && ref.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const item = (icon, label, onClick) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        setOpen(false);
        onClick();
      }}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  );

  return (
    <div class="menu" ref={ref}>
      <button
        type="button"
        class="btn ghost small"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Avatar name={s.user.fullName} />
        <span class="sr-only">{t('menu.account', { name: s.user.fullName })}</span>
      </button>
      {open && (
        <div class="menu-list" role="menu">
          <div style={{ padding: '0.5rem 0.7rem' }}>
            <strong>{s.user.fullName}</strong>
            <div class="muted" style={{ fontSize: '0.85rem' }}>
              {s.roles?.map(roleName).join(', ') || s.user.username}
            </div>
          </div>
          <div style={{ padding: '0 0.7rem 0.4rem' }}>
            <LanguagePicker onChange={rememberLocale} />
          </div>
          <hr />
          <a
            href="/settings"
            role="menuitem"
            onClick={(e) => {
              setOpen(false);
              linkTo('/settings')(e);
            }}
          >
            <Icon name="settings" size={18} />
            {t('nav.settings')}
          </a>
          {item('lock', t('menu.lock'), lock)}
          {item('switch', t('menu.switchUser'), switchUser)}
          <hr />
          {item('logout', t('menu.signOut'), () => logout())}
          {!isOffline.value &&
            item('logout', t('menu.signOutEverywhere'), () => logout({ everywhere: true }))}
        </div>
      )}
    </div>
  );
}

function ReconnectBanner() {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await reconnect(password);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
      setPassword('');
    }
  };
  return (
    <div class="banner info" role="status">
      <form class="row" style={{ width: '100%' }} onSubmit={submit}>
        <Icon name="check" />
        <span>{t('net.reconnect')}</span>
        <span class="spacer" />
        <div style={{ minWidth: '220px' }}>
          <Field
            label={t('login.password')}
            type="password"
            value={password}
            onInput={setPassword}
            autocomplete="current-password"
          />
        </div>
        <Button type="submit" class="small" busy={busy} disabled={!password}>
          {t('net.reconnectButton')}
        </Button>
        {error && (
          <div style={{ width: '100%' }}>
            <Alert error={error} />
          </div>
        )}
      </form>
    </div>
  );
}
