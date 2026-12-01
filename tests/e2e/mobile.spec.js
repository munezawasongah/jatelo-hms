/** Phase 1 end-to-end on a tablet-sized touch screen: sign-in and the navigation drawer. */
import { test, expect } from '@playwright/test';
import { E2E } from './fixtures.js';
import { en, signIn, expectHome, signOut } from './helpers.js';

const { admin } = E2E.users;

test('signs in and navigates with the drawer on a tablet', async ({ page }) => {
  await signIn(page, admin);
  await expectHome(page, admin);
  const drawer = page.locator('.sidebar');
  await expect(drawer).not.toHaveClass(/open/);
  await page.getByRole('button', { name: en.nav.menu, exact: true }).click();
  await expect(drawer).toHaveClass(/open/);
  await drawer.getByRole('link', { name: en.nav.settings }).click();
  await expect(page.getByRole('heading', { name: en.nav.settings, exact: true })).toBeVisible();
  await expect(drawer).not.toHaveClass(/open/);
  await signOut(page, admin);
});
