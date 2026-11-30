/** Chooses the screen from the sign-in state and, once signed in, from the path. */
import { t } from './i18n/index.js';
import { Spinner } from './components/ui.jsx';
import { UpdatePrompt } from './components/UpdatePrompt.jsx';
import { status, session, locked } from './state/session.js';
import { path } from './state/router.js';
import { Login } from './screens/Login.jsx';
import { Mfa } from './screens/Mfa.jsx';
import { ChangePassword } from './screens/ChangePassword.jsx';
import { LockScreen } from './screens/LockScreen.jsx';
import { Shell } from './screens/Shell.jsx';
import { Home } from './screens/Home.jsx';
import { Settings } from './screens/Settings.jsx';
import { NotFound } from './screens/NotFound.jsx';

/** Signed-in pages by path. */
const ROUTES = [
  { match: (p) => p === '/', page: Home },
  { match: (p) => p === '/settings' || p.startsWith('/settings/'), page: Settings },
];

function Screen() {
  if (status.value === 'booting') {
    return (
      <main class="auth-page">
        <Spinner label={t('common.loading')} />
      </main>
    );
  }
  if (session.value && locked.value) return <LockScreen />;
  if (status.value === 'mfa') return <Mfa />;
  if (status.value === 'changePassword') return <ChangePassword />;
  if (status.value !== 'ready' || !session.value) return <Login />;
  const Page = ROUTES.find((r) => r.match(path.value))?.page ?? NotFound;
  return (
    <Shell>
      <Page />
    </Shell>
  );
}

export function App() {
  return (
    <>
      <Screen />
      <UpdatePrompt />
    </>
  );
}
