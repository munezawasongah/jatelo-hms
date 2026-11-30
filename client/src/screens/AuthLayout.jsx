import brand, { copyrightLine } from '@jatelo-hms/shared/brand';
import { t, locale } from '../i18n/index.js';
import { BrandMark, LanguagePicker, ThemeButton, Icon } from '../components/ui.jsx';
import { online } from '../state/net.js';
import { setLocale } from '../state/prefs.js';

/** Frame shared by the sign-in, two-factor, password-change and lock screens. */
export function AuthLayout({ title, children, class: cls = '' }) {
  return (
    <main class={`auth-page ${cls}`}>
      <div class="auth-card">
        <div class="card">
          <div class="auth-brand">
            <BrandMark />
            <div>
              <div class="name">{brand.productName}</div>
              <div class="tagline">{brand.tagline[locale.value] ?? brand.tagline.en}</div>
            </div>
          </div>
          {title && <h1>{title}</h1>}
          {children}
          <div class="auth-tools">
            <span class={`badge ${online.value ? 'online' : 'offline'}`}>
              <Icon name={online.value ? 'check' : 'alert'} size={14} />
              {online.value ? t('net.online') : t('net.offline')}
            </span>
            <span class="row" style={{ gap: '0.25rem' }}>
              <LanguagePicker onChange={setLocale} />
              <ThemeButton class="secondary" />
            </span>
          </div>
        </div>
        <p class="auth-foot">{copyrightLine()}</p>
      </div>
    </main>
  );
}
