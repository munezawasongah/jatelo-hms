/** Steps shared by the end-to-end tests. Visible texts come from the app's own dictionary. */
import { expect } from '@playwright/test';
import en from '../../client/src/i18n/en.js';

export { en };

export async function signIn(page, user, password = user.password) {
  await page.goto('/');
  await page.getByLabel(en.login.username).fill(user.username);
  await page.getByLabel(en.login.password, { exact: true }).fill(password);
  await page.getByRole('button', { name: en.login.submit, exact: true }).click();
}

export async function expectHome(page, user) {
  await expect(
    page.getByRole('heading', { name: new RegExp(`, ${user.fullName.split(' ')[0]}$`) }),
  ).toBeVisible();
}

export async function openUserMenu(page, user) {
  await page
    .getByRole('button', { name: en.menu.account.replace('{name}', user.fullName) })
    .click();
}

export async function menuItem(page, user, label) {
  await openUserMenu(page, user);
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}

export async function signOut(page, user) {
  await menuItem(page, user, en.menu.signOut);
  await expect(page.getByLabel(en.login.username)).toBeVisible();
}

/** The person shown in the top bar is signed in (on whatever page they were on). */
export async function expectSignedInAs(page, user) {
  await expect(
    page.getByRole('button', { name: en.menu.account.replace('{name}', user.fullName) }),
  ).toBeVisible();
}
