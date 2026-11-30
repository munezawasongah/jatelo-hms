import { t } from '../i18n/index.js';
import { linkTo } from '../state/router.js';

export function NotFound() {
  return (
    <div class="card">
      <h1>{t('notFound.title')}</h1>
      <p class="muted">{t('notFound.help')}</p>
      <a class="btn" href="/" onClick={linkTo('/')}>
        {t('nav.home')}
      </a>
    </div>
  );
}
