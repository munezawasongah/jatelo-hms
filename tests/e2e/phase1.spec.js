/**
 * Phase 1 end-to-end: everything a person does before clinical work starts — install the
 * app, sign in (password, two-step, PIN, offline), change password, language and theme,
 * lock and unlock, and sign out — in a real browser against a real server.
 */
import { test, expect } from '@playwright/test';
import { authenticator } from 'otplib';
import brand from '../../shared/brand.config.js';
import sw from '../../client/src/i18n/sw.js';
import { E2E } from './fixtures.js';
import { en, signIn, expectHome, expectSignedInAs, menuItem, signOut } from './helpers.js';

const { admin, newbie, nurse, mfa, pin } = E2E.users;

test.describe.configure({ mode: 'serial' });

test('serves the installable app with security headers', async ({ page, request }) => {
  const res = await request.get('/');
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h['content-security-policy']).toContain("default-src 'self'");
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['cache-control']).toBe('no-cache');

  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({ name: brand.productName, display: 'standalone' });
  expect(manifest.icons.map((i) => i.sizes)).toEqual(
    expect.arrayContaining(['192x192', '512x512']),
  );

  const errors = [];
  page.on(
    'console',
    (m) =>
      m.type() === 'error' && /Content Security Policy/.test(m.text()) && errors.push(m.text()),
  );
  await page.goto('/');
  await expect(page).toHaveTitle(brand.productName);
  await expect(page.getByRole('heading', { name: en.login.title })).toBeVisible();
  await expect(page.getByText(en.net.online, { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => navigator.serviceWorker.ready.then((r) => Boolean(r.active))),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('explains a wrong password', async ({ page }) => {
  await signIn(page, admin, 'not the password');
  await expect(page.getByText(en.errors.INVALID_CREDENTIALS)).toBeVisible();
  await expect(page.getByLabel(en.login.password, { exact: true })).toHaveValue('');
});

test('makes a new account change its password, then keeps the session across a reload', async ({
  page,
}) => {
  await signIn(page, newbie);
  await expect(page.getByRole('heading', { name: en.password.mustChangeTitle })).toBeVisible();
  // Nothing else is reachable until the password is changed.
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: en.password.mustChangeTitle })).toBeVisible();

  await page.getByLabel(en.password.current).fill(newbie.password);
  await page.getByLabel(en.password.new, { exact: true }).fill('short');
  await expect(page.getByText(en.password.tooShort.replace('{min}', '10'))).toBeVisible();
  await page.getByLabel(en.password.new, { exact: true }).fill(newbie.newPassword);
  await page.getByLabel(en.password.repeat).fill(newbie.newPassword);
  await page.getByRole('button', { name: en.password.submit }).click();
  // They land on the page they tried to open.
  await expect(page.getByRole('heading', { name: en.nav.settings, exact: true })).toBeVisible();
  await page.getByRole('link', { name: en.nav.home }).click();
  await expectHome(page, newbie);
  await expect(page.getByText(en.roles.records)).toBeVisible();

  await page.reload();
  await expectHome(page, newbie);
  await signOut(page, newbie);
  await page.reload();
  await expect(page.getByLabel(en.login.username)).toBeVisible();
});

test('switches to Kiswahili and dark theme, and remembers both', async ({ page }) => {
  await signIn(page, admin);
  await expectHome(page, admin);
  await page.getByRole('link', { name: en.nav.settings }).first().click();
  await page.getByLabel(en.settings.theme, { exact: true }).selectOption('dark');
  await page.getByLabel(en.settings.language, { exact: true }).selectOption('sw');
  await expect(page.getByRole('heading', { name: sw.nav.settings, exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'sw');

  await page.reload();
  await expect(page.getByRole('link', { name: sw.settings.tabs.security })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel(sw.settings.language, { exact: true }).selectOption('en');
  await page.getByLabel(en.settings.theme, { exact: true }).selectOption('system');
  await expect(page.getByRole('link', { name: en.settings.tabs.security })).toBeVisible();
});

test('locks the screen and unlocks with the password checked on this device', async ({ page }) => {
  await signIn(page, nurse);
  await expectHome(page, nurse);
  await menuItem(page, nurse, en.menu.lock);
  await expect(page.getByText(en.lock.locked)).toBeVisible();
  await expect(page.getByText(en.home.offlineUntil)).toBeHidden();

  await page.getByLabel(en.login.password, { exact: true }).fill('wrong password here');
  await page.getByRole('button', { name: en.lock.unlock }).click();
  await expect(page.getByText(en.errors.INVALID_CREDENTIALS)).toBeVisible();
  await page.getByLabel(en.login.password, { exact: true }).fill(nurse.password);
  await page.getByRole('button', { name: en.lock.unlock }).click();
  await expectHome(page, nurse);
});

test('signs in offline on a device used before, and goes back online when the server returns', async ({
  page,
  context,
}) => {
  await signIn(page, nurse);
  await expectHome(page, nurse);
  await signOut(page, nurse);

  await context.setOffline(true);
  await expect(page.getByText(en.login.offlineNotice)).toBeVisible();
  // Someone who never signed in on this device cannot sign in offline.
  await page.getByLabel(en.login.username).fill(admin.username);
  await page.getByLabel(en.login.password, { exact: true }).fill(admin.password);
  await page.getByRole('button', { name: en.login.submitOffline }).click();
  await expect(page.getByText(en.errors.OFFLINE_NO_ACCOUNT)).toBeVisible();

  await page.getByLabel(en.login.username).fill(nurse.username);
  await page.getByLabel(en.login.password, { exact: true }).fill(nurse.password);
  await page.getByRole('button', { name: en.login.submitOffline }).click();
  await expectHome(page, nurse);
  await expect(page.getByText(en.net.offlineBanner)).toBeVisible();
  await expect(page.getByText(en.net.workingOffline).first()).toBeVisible();

  await context.setOffline(false);
  await expect(page.getByText(en.net.reconnect)).toBeVisible();
  await page.locator('.banner').getByLabel(en.login.password, { exact: true }).fill(nurse.password);
  await page.getByRole('button', { name: en.net.reconnectButton }).click();
  await expect(page.getByText(en.net.reconnect)).toBeHidden();
  await expect(page.locator('.topbar').getByText(en.net.online)).toBeVisible();
});

test('signs out every open tab together', async ({ context }) => {
  const one = await context.newPage();
  await signIn(one, admin);
  await expectHome(one, admin);
  const two = await context.newPage();
  await two.goto('/');
  await expectHome(two, admin);

  await signOut(one, admin);
  await expect(two.getByLabel(en.login.username)).toBeVisible();
  await expect(two.getByText(en.login.ended.signedOutElsewhere)).toBeVisible();
});

test('quick-switches users with a PIN on a registered device', async ({ page }) => {
  // An administrator registers this browser as a device of the facility.
  await signIn(page, admin);
  await expectHome(page, admin);
  await page.goto('/settings/device');
  await page.getByLabel(en.device.name).fill('Ward 3 tablet');
  await page.getByLabel(en.device.kind).selectOption('mobile');
  await page.getByRole('button', { name: en.device.register }).click();
  await expect(page.getByText(en.device.registered)).toBeVisible();
  await expect(page.getByText(/^D\d{2,3}$/)).toBeVisible();
  await signOut(page, admin);

  // The clinician signs in with the password on this device and sets a PIN.
  await signIn(page, pin);
  await expectHome(page, pin);
  await page.goto('/settings/security');
  const pinCard = page.locator('section', { hasText: en.pin.settingsTitle });
  await pinCard.getByLabel(en.login.password, { exact: true }).fill(pin.password);
  await pinCard.getByLabel(en.pin.pin, { exact: true }).fill('1234');
  await pinCard.getByRole('button', { name: en.pin.set }).click();
  await expect(pinCard.getByText(en.errors.PIN_TOO_SIMPLE)).toBeVisible();
  await pinCard.getByLabel(en.login.password, { exact: true }).fill(pin.password);
  await pinCard.getByLabel(en.pin.pin, { exact: true }).fill('2580');
  await pinCard.getByRole('button', { name: en.pin.set }).click();
  await expect(pinCard.getByText(en.pin.saved)).toBeVisible();

  // Hand the device over, then come back with the PIN.
  await menuItem(page, pin, en.menu.switchUser);
  await expect(page.getByRole('heading', { name: en.pin.title })).toBeVisible();
  await page.getByRole('button', { name: pin.fullName }).click();
  for (const d of '2580')
    await page.locator('.keypad').getByRole('button', { name: d, exact: true }).click();
  await page.locator('.keypad').getByRole('button', { name: en.pin.ok }).click();
  await expectSignedInAs(page, pin);

  // Wrong PINs are refused.
  await menuItem(page, pin, en.menu.switchUser);
  await page.getByRole('button', { name: pin.fullName }).click();
  await page.keyboard.type('9999');
  await page.keyboard.press('Enter');
  await expect(page.getByText(en.errors.PIN_INVALID)).toBeVisible();
});

test('turns on two-step sign-in and then requires a code or a recovery code', async ({ page }) => {
  await signIn(page, mfa);
  await expectHome(page, mfa);
  await page.goto('/settings/security');
  await page.getByRole('button', { name: en.mfa.enable }).click();
  await expect(page.getByRole('img', { name: en.mfa.qrAlt })).toBeVisible();
  const secret = (
    await page.locator('p', { hasText: en.mfa.manual }).locator('.mono').innerText()
  ).trim();
  const mfaCard = page.locator('section', { hasText: en.mfa.settingsTitle });
  await mfaCard.getByLabel(en.mfa.code).fill(authenticator.generate(secret));
  await mfaCard.getByRole('button', { name: en.mfa.confirm }).click();
  await expect(page.getByText(en.mfa.enabled)).toBeVisible();
  const codes = await page.locator('.codes span').allInnerTexts();
  expect(codes).toHaveLength(10);
  await page.getByRole('button', { name: en.mfa.savedCodes }).click();
  await expect(page.getByText(en.mfa.isOn)).toBeVisible();
  await signOut(page, mfa);

  // Next sign-in asks for a code. The code just used cannot be replayed, so use the next one.
  await signIn(page, mfa);
  await expect(page.getByRole('heading', { name: en.mfa.title })).toBeVisible();
  const next = authenticator.clone({ epoch: Date.now() + 30_000 }).generate(secret);
  await page.getByLabel(en.mfa.code).fill(next);
  await page.getByRole('button', { name: en.mfa.submit }).click();
  await expectHome(page, mfa);
  await signOut(page, mfa);

  // A recovery code works once.
  await signIn(page, mfa);
  await page.getByRole('button', { name: en.mfa.useRecovery }).click();
  await page.getByLabel(en.mfa.recoveryCode).fill(codes[0]);
  await page.getByRole('button', { name: en.mfa.submit }).click();
  await expectHome(page, mfa);
});
