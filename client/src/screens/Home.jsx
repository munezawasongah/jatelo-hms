/** Signed-in start page: who, where, roles, connection and this device's offline readiness. */
import { useEffect, useState } from 'preact/hooks';
import brand from '@jatelo-hms/shared/brand';
import { t, formatDateTime, intlLocale, roleName } from '../i18n/index.js';
import { Icon } from '../components/ui.jsx';
import { online, server } from '../state/net.js';
import { session, device } from '../state/session.js';
import { linkTo } from '../state/router.js';

const ZONE = brand.defaultTimezone;

/** Hour of the day (0-23) in the hospital's time zone. */
const hourIn = (date) =>
  Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: ZONE }).format(
      date,
    ),
  ) % 24;

function greeting(hour) {
  if (hour < 12) return 'home.morning';
  if (hour < 17) return 'home.afternoon';
  return 'home.evening';
}

export function Home() {
  const s = session.value;
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const firstName = s.user.fullName.split(/\s+/)[0];
  const today = new Intl.DateTimeFormat(intlLocale.value, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: ZONE,
  }).format(now);

  return (
    <div>
      <div class="section">
        <h1>{t(greeting(hourIn(now)), { name: firstName })}</h1>
        <p class="muted">{today}</p>
      </div>

      <div class="grid">
        <section class="card" aria-labelledby="h-you">
          <h2 id="h-you">
            <Icon name="user" /> {t('home.you')}
          </h2>
          <dl class="facts">
            <dt>{t('home.name')}</dt>
            <dd>{s.user.fullName}</dd>
            <dt>{t('login.username')}</dt>
            <dd class="mono">{s.user.username}</dd>
            <dt>{t('home.roles')}</dt>
            <dd>{s.roles?.length ? s.roles.map(roleName).join(', ') : t('home.noRoles')}</dd>
            <dt>{t('home.lastSignIn')}</dt>
            <dd>{s.user.lastLoginAt ? formatDateTime(s.user.lastLoginAt) : '—'}</dd>
          </dl>
        </section>

        <section class="card" aria-labelledby="h-facility">
          <h2 id="h-facility">
            <Icon name="home" /> {t('home.facility')}
          </h2>
          <dl class="facts">
            <dt>{t('home.facilityName')}</dt>
            <dd>{s.facility?.name}</dd>
            <dt>{t('home.facilityCode')}</dt>
            <dd class="mono">{s.facility?.code}</dd>
            <dt>{t('home.server')}</dt>
            <dd>
              {server.value
                ? t(`home.mode.${server.value.mode}`) + ` · v${server.value.version}`
                : t('net.offline')}
            </dd>
          </dl>
        </section>

        <section class="card" aria-labelledby="h-conn">
          <h2 id="h-conn">
            <Icon name="shield" /> {t('home.connection')}
          </h2>
          <dl class="facts">
            <dt>{t('home.status')}</dt>
            <dd>
              <span class={`badge ${online.value ? 'online' : 'offline'}`}>
                <span class="dot" />
                {s.mode === 'offline'
                  ? t('net.workingOffline')
                  : online.value
                    ? t('net.online')
                    : t('net.offline')}
              </span>
            </dd>
            <dt>{t('home.offlineUntil')}</dt>
            <dd>{s.grantExpiresAt ? formatDateTime(s.grantExpiresAt) : '—'}</dd>
            <dt>{t('home.thisDevice')}</dt>
            <dd>
              {device.value ? (
                <span>
                  {device.value.name} <span class="mono">({device.value.code})</span>
                </span>
              ) : (
                <a href="/settings/device" onClick={linkTo('/settings/device')}>
                  {t('home.deviceNotRegistered')}
                </a>
              )}
            </dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
