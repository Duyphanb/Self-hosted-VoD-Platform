import { vietnameseStrings as strings } from '../src/strings/vi';
import { test, expect, type Page } from '@playwright/test';

test('real Compose session: sign in, reload, two tabs, sign out and offline retry', async ({
  page, context, request
}) => {
  const email = `browser-${Date.now()}-${test.info().project.name}@example.com`;
  const password = 'Browser-fixture-only!0931';
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const registered = await request.post('/api/v1/auth/register', {
    headers: { Origin: origin }, data: { email, password, displayName: 'Browser Viewer' }
  });
  expect(registered.status()).toBe(201);
  const profile = await registered.json();
  const signIn = async (tab: Page) => {
    await tab.goto('/login');
    await tab.getByLabel(strings.auth.email, { exact: true }).fill(email);
    await tab.getByLabel(strings.auth.password, { exact: true }).fill(password);
    await tab.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
    await expect(tab.getByRole('button', { name: strings.layout.accountMenu + ' Browser Viewer', exact: true })).toBeVisible();
  };
  const verifyMemory = async (tab: Page) => {
    await tab.goto('/account');
    await expect(tab.getByRole('textbox', { name: strings.auth.displayName })).toHaveValue('Browser Viewer');
    const marker = await tab.evaluate(() => JSON.parse(localStorage.getItem('vod.auth.marker.v2')!));
    expect(marker.userId).toBe(profile.id);
    expect(Object.keys(marker).sort()).toEqual(['generation', 'logoutPending', 'userId', 'version']);
    expect(await tab.evaluate(() => localStorage.getItem('vod.auth.session.v1'))).toBeNull();
    expect(await tab.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
    expect(await tab.evaluate(() => indexedDB.databases().then(databases => databases.length))).toBe(0);
  };
  await signIn(page);
  await page.reload();
  await verifyMemory(page);
  const cookie = (await context.cookies()).find(cookie => cookie.name === 'vod_refresh');
  expect({
    exists: !!cookie,
    secure: cookie?.secure,
    httpOnly: cookie?.httpOnly,
    sameSite: cookie?.sameSite,
    path: cookie?.path
  }).toEqual({ exists: true, secure: true, httpOnly: true, sameSite: 'Strict', path: '/api/v1/auth' });
  const other = await context.newPage();
  await verifyMemory(other);
  await signOut(page);
  await expect(page.getByRole('link', { name: strings.auth.signIn, exact: true })).toBeVisible();
  await other.bringToFront();
  await expect(other.getByRole('link', { name: strings.auth.signIn, exact: true })).toBeVisible();
  expect((await context.cookies()).some(cookie => cookie.name === 'vod_refresh')).toBe(false);
  await signIn(page);
  // Keep the SPA reachable, but make its logout endpoint unreachable, including after reload.
  await context.route('**/api/v1/auth/logout', route => route.abort('internetdisconnected'));
  await signOut(page);
  await expect(page.getByRole('alert')).toContainText(strings.auth.signOutUnconfirmed);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText(strings.auth.signOutUnconfirmed);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('vod.auth.marker.v2')!).logoutPending)).toBe(true);
  await context.unroute('**/api/v1/auth/logout');
  // Reconciliation leaves logout pending; only this explicit action retries it.
  await page.getByRole('button', { name: strings.auth.retrySignOut, exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect((await context.cookies()).some(cookie => cookie.name === 'vod_refresh')).toBe(false);
  await page.reload();
  await expect(page.getByRole('link', { name: strings.auth.signIn, exact: true })).toBeVisible();
});

async function signOut(page: Page) {
  await page.getByRole('button', { name: strings.layout.accountMenu }).click();
  await page.getByRole('menuitem', { name: strings.auth.signOut }).click();
}

test('M11 persists each profile through refresh and account switches without storing it', async ({
  page, request, baseURL
}) => {
  const origin = new URL(baseURL!).origin;
  const password = 'Browser-fixture-only!0931';
  const name = page.getByRole('textbox', { name: strings.auth.displayName });
  const emailField = page.getByRole('textbox', { name: strings.auth.email });
  const menu = page.getByRole('button', { name: strings.layout.accountMenu });
  const markerKey = 'vod.auth.marker.v2';
  const verifyStorage = async (id: string) => {
    expect(await page.evaluate(key => Object.keys(localStorage).every(item => item === key), markerKey)).toBe(true);
    const marker = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), markerKey);
    expect(Object.keys(marker).sort()).toEqual(['generation', 'logoutPending', 'userId', 'version']);
    expect(marker).toEqual({ generation: expect.any(Number), logoutPending: false, userId: id, version: 2 });
    return marker.generation;
  };
  const viewers = [];
  for (const suffix of ['A', 'B']) {
    const email = 'm11-' + suffix.toLowerCase() + '-' + Date.now() + '@example.com';
    const displayName = 'Viewer ' + suffix;
    const registered = await request.post('/api/v1/auth/register', {
      headers: { Origin: origin }, data: { email, password, displayName }
    });
    expect(registered.status()).toBe(201);
    const { id } = await registered.json();
    viewers.push({ id, email, displayName });
  }
  for (const index of [0, 1, 0]) {
    const viewer = viewers[index];
    await page.goto('/login');
    await page.getByLabel(strings.auth.email, { exact: true }).fill(viewer.email);
    await page.getByLabel(strings.auth.password, { exact: true }).fill(password);
    await page.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
    await expect(menu).toHaveText(viewer.displayName);
    await menu.click();
    await page.getByRole('menuitem', { name: strings.common.account }).click();
    await expect(name).toHaveValue(viewer.displayName);
    await expect(emailField).toHaveValue(viewer.email);
    const generation = await verifyStorage(viewer.id);
    if (viewer.displayName.startsWith('Viewer')) {
      viewer.displayName = 'Người xem ' + index;
      await name.fill(viewer.displayName);
      const response = page.waitForResponse(r => r.url() === origin + '/api/v1/users/me'
        && r.request().method() === 'PUT');
      await page.getByRole('button', { name: strings.settings.save, exact: true }).click();
      const saved = await response;
      expect(saved.status()).toBe(200);
      expect(saved.request().postDataJSON()).toEqual({ displayName: viewer.displayName });
      expect(await saved.json()).toMatchObject(viewer);
      await expect(menu).toHaveText(viewer.displayName);
      expect(await verifyStorage(viewer.id)).toBe(generation);
    }
    const refreshed = page.waitForResponse(r => r.url() === origin + '/api/v1/auth/refresh'
      && r.request().method() === 'POST');
    await page.reload();
    expect((await refreshed).status()).toBe(200);
    await expect(menu).toHaveText(viewer.displayName);
    await expect(name).toHaveValue(viewer.displayName);
    await expect(emailField).toHaveValue(viewer.email);
    expect(await verifyStorage(viewer.id)).toBe(generation);
    await signOut(page);
    await expect(page.getByRole('link', { name: strings.auth.signIn, exact: true })).toBeVisible();
  }
});
