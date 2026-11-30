/**
 * Shared UI building blocks: buttons, form fields, alerts, icons, language and theme pickers.
 */
import { useState, useId } from 'preact/hooks';
import brand from '@jatelo-hms/shared/brand';
import { t, locale, LANGUAGES, errorText } from '../i18n/index.js';
import { theme, setTheme, THEMES } from '../state/prefs.js';

const PATHS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8.1-2.2l1.6 1.2-2 3.4-1.9-.7a7 7 0 0 1-1.9 1.1l-.3 2h-4l-.3-2a7 7 0 0 1-1.9-1.1l-1.9.7-2-3.4 1.6-1.2a7 7 0 0 1 0-2.2L3.5 9.6l2-3.4 1.9.7a7 7 0 0 1 1.9-1.1l.3-2h4l.3 2a7 7 0 0 1 1.9 1.1l1.9-.7 2 3.4-1.6 1.2a7 7 0 0 1 0 2.2z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  switch: 'M7 7h13l-4-4M17 17H4l4 4',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z',
  monitor: 'M3 4h18v12H3zM8 20h8M12 16v4',
  menu: 'M3 6h18M3 12h18M3 18h18',
  eye: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12zm11 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  eyeOff:
    'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c7 0 11 7 11 7a18 18 0 0 1-3.2 4M6.6 6.6A18 18 0 0 0 1 12s4 7 11 7a10 10 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  shield: 'M12 2l8 4v6c0 5-3.5 9-8 10-4.5-1-8-5-8-10V6z',
  key: 'M15 7a4 4 0 1 1-3.9 5H3v4h3v-2h2v2h2v-4h1.1A4 4 0 0 1 15 7z',
  device: 'M5 3h14v14H5zM9 21h6M12 17v4',
  globe:
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20',
  check: 'M4 12l5 5L20 6',
  alert: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 11v6M12 7h.01',
};

export function Icon({ name, size = 20, title }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Spinner({ label }) {
  return (
    <span class="row" role="status">
      <span class="spinner" aria-hidden="true" />
      {label && <span>{label}</span>}
    </span>
  );
}

export function Button({ busy, children, class: cls = '', type = 'button', ...rest }) {
  return (
    <button type={type} class={`btn ${cls}`} disabled={busy || rest.disabled} {...rest}>
      {busy ? <span class="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/** Text input with a label, hint and error, wired for screen readers. */
export function Field({ label, hint, error, type = 'text', value, onInput, ...rest }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const isPassword = type === 'password';
  const input = (
    <input
      id={id}
      class="input"
      type={isPassword && shown ? 'text' : type}
      value={value}
      onInput={(e) => onInput?.(e.currentTarget.value)}
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={hint || error ? `${id}-d` : undefined}
      {...rest}
    />
  );
  return (
    <div class="field">
      <label for={id}>{label}</label>
      {isPassword ? (
        <div class="password-wrap">
          {input}
          <button
            type="button"
            onClick={() => setShown(!shown)}
            aria-label={shown ? t('common.hidePassword') : t('common.showPassword')}
            aria-pressed={shown}
          >
            <Icon name={shown ? 'eyeOff' : 'eye'} size={18} />
          </button>
        </div>
      ) : (
        input
      )}
      {(hint || error) && (
        <span id={`${id}-d`} class="hint" style={error ? { color: 'var(--danger)' } : undefined}>
          {error || hint}
        </span>
      )}
    </div>
  );
}

export function SelectField({ label, value, onChange, options, hint }) {
  const id = useId();
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <select id={id} class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint && <span class="hint">{hint}</span>}
    </div>
  );
}

/** Message box. Pass `error` to show any thrown error in the right words. */
export function Alert({ kind = 'info', error, children }) {
  const text = error ? errorText(error) : children;
  if (!text) return null;
  const k = error ? 'error' : kind;
  return (
    <div
      class={`alert ${k}`}
      role={k === 'error' || k === 'warning' ? 'alert' : 'status'}
      aria-live="polite"
    >
      <Icon
        name={k === 'error' || k === 'warning' ? 'alert' : k === 'success' ? 'check' : 'info'}
      />
      <div>
        {text}
        {error?.requestId && (
          <div class="muted mono" style={{ fontSize: '0.8rem' }}>
            {t('errors.reference', { id: error.requestId })}
          </div>
        )}
      </div>
    </div>
  );
}

export function Avatar({ name }) {
  const initials = String(name ?? '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
  return (
    <span class="avatar" aria-hidden="true">
      {initials || '?'}
    </span>
  );
}

export function LanguagePicker({ onChange }) {
  return (
    <label class="row" style={{ gap: '0.4rem' }}>
      <Icon name="globe" size={18} title={t('settings.language')} />
      <select
        class="input"
        style={{ minHeight: '36px', width: 'auto', padding: '0.2rem 0.5rem' }}
        value={locale.value}
        onChange={(e) => onChange(e.currentTarget.value)}
        aria-label={t('settings.language')}
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const THEME_ICON = { system: 'monitor', light: 'sun', dark: 'moon' };

/** Cycles system → light → dark. */
export function ThemeButton({ class: cls = 'ghost' }) {
  const next = THEMES[(THEMES.indexOf(theme.value) + 1) % THEMES.length];
  return (
    <button
      type="button"
      class={`btn ${cls} small`}
      onClick={() => setTheme(next)}
      aria-label={t('settings.themeNow', { theme: t(`settings.themes.${theme.value}`) })}
      title={t('settings.themeNow', { theme: t(`settings.themes.${theme.value}`) })}
    >
      <Icon name={THEME_ICON[theme.value]} size={18} />
    </button>
  );
}

export function BrandMark({ size = 48 }) {
  return <img src={brand.assets.logo} width={size} height={size} alt="" />;
}
