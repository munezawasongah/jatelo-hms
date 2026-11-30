/** Start-up: theme and language, server connection, saved session, service worker. */
import { render } from 'preact';
import brand from '@jatelo-hms/shared/brand';
import './styles/app.css';
import { App } from './app.jsx';
import { loadPrefs } from './state/prefs.js';
import { startNetwork } from './state/net.js';
import { boot } from './state/session.js';
import { startServiceWorker } from './components/UpdatePrompt.jsx';

// Brand colours live in shared/brand.config.js only.
const css = document.documentElement.style;
css.setProperty('--brand-primary', brand.colors.primary);
css.setProperty('--brand-primary-dark', brand.colors.primaryDark);
css.setProperty('--brand-accent', brand.colors.accent);
css.setProperty('--brand-danger', brand.colors.danger);
css.setProperty('--brand-warning', brand.colors.warning);
css.setProperty('--brand-success', brand.colors.success);

render(<App />, document.getElementById('app'));

await loadPrefs();
await startNetwork();
await boot();
startServiceWorker();
