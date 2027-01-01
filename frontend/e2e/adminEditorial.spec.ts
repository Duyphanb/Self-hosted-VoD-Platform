import { expect, test, type Page } from '@playwright/test';
import axe from 'axe-core';
import { revisionText as r } from '../src/strings/revision';
import { editorial as t } from '../src/features/admin/editorialStrings';
import { vietnameseStrings as strings } from '../src/strings/vi';

test.use({ extraHTTPHeaders: { 'X-Fixture-App': '1' } });

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function adminFixtures(page: Page) {
  const titles = ['Ngày mùa', 'Biển tím', 'Trăng non', 'Phố vắng'].map((title, index) => ({
    version: '4', id: uuid(index + 1), title, contentType: 'MOVIE', status: 'PUBLISHED', partLabel: null, posterUrl: null,
    description: '', slug: 'title-' + index, genres: [], releaseYear: null, episodeCount: 1, playableEpisodeCount: 1,
    availability: 'PLAYABLE'
  }));
  const collections = ['Phim mùa hè', 'Hành trình xa'].map((name, index) => ({
    id: uuid(index + 10), name, description: '', status: 'PUBLISHED', titleIds: titles.map(title => title.id),
    revision: '1', homeRevision: '7'
  }));
  const orders = { pinIds: [uuid(10), uuid(11)], heroTitleIds: [uuid(1), uuid(2)], revision: '7', defaultConsumed: true };
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/refresh' || path === '/api/v1/auth/login') {
      return route.fulfill({ json: { accessToken: 'synthetic', expiresInSeconds: 900,
        user: { id: uuid(99), email: 'an@example.test', displayName: 'An', roles: ['ROLE_ADMIN'] } } });
    }
    if (path === '/api/v1/admin/editor-drafts') {
      const payload = route.request().method() === 'PUT' ? route.request().postDataJSON().payload : null;
      return route.fulfill({ json: { version: payload ? '1' : '0', payload,
        savedAt: payload ? '2027-01-01T09:00:00Z' : null } });
    }
    if (path === '/api/v1/admin/home-editorial') {
      if (route.request().method() === 'PUT') {
        const { pinIds, heroTitleIds, expectedHomeRevision } = route.request().postDataJSON();
        expect({ pinIds, heroTitleIds, expectedHomeRevision }).toEqual({
          pinIds: [uuid(11), uuid(10)], heroTitleIds: [uuid(2), uuid(1)], expectedHomeRevision: '7'
        });
        return route.fulfill({ json: { ...orders, pinIds, heroTitleIds, revision: '8' } });
      }
      return route.fulfill({ json: orders });
    }
    if (path === `/api/v1/admin/collections/${uuid(10)}`) {
      return route.fulfill({ json: { ...collections[0], name: 'Â'.repeat(100) } });
    }
    if (path === '/api/v1/admin/collections') {
      return route.fulfill({ json: { items: collections, size: 20, page: 0, totalElements: 2 } });
    }
    if (path === '/api/v1/admin/titles' || path === '/api/v1/titles') {
      return route.fulfill({ json: { items: titles, page: { page: 0, size: 100, totalElements: 4, totalPages: 1 } } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

test('editorial Home orders preserve real keyboard focus at boundaries and reflow', async ({ page }) => {
  await adminFixtures(page);
  await page.goto('/admin/collections/home');
  const first = page.getByRole('button', { name: t.action(strings.admin.down, 'Ngày mùa', 1) });
  await first.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: t.action(strings.admin.down, 'Ngày mùa', 2) })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: t.action(t.remove, 'Ngày mùa', 2) })).toBeFocused();
  const second = page.getByRole('button', { name: t.action(strings.admin.up, 'Hành trình xa', 2) });
  await second.focus();
  await page.keyboard.press('Enter');
  const moved = page.getByRole('button', { name: t.action(strings.admin.up, 'Hành trình xa', 1) });
  await expect(moved).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(moved).toBeFocused();
  await page.getByRole('button', { name: t.saveHome }).press('Enter');
  await expect(page.getByText(t.saved)).toBeVisible();
  await checkLayout(page);
});

test('member reordering and archive confirmation preserve keyboard focus', async ({ page }) => {
  await adminFixtures(page);
  await page.goto(`/admin/collections/${uuid(10)}`);
  const archive = page.getByRole('button', { name: strings.admin.archive });
  await archive.press('Enter');
  await expect(page.getByRole('button', { name: strings.common.cancel })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(archive).toBeFocused();
  const move = page.getByRole('button', { name: t.action(strings.admin.up, 'Biển tím', 2) });
  await move.press('Space');
  await expect(page.getByRole('button', { name: t.action(strings.admin.up, 'Biển tím', 1) })).toBeFocused();
  await expect(archive).toBeDisabled();
  await checkLayout(page);
});

test('a saved personal edit survives reload and requires explicit reconciliation after the source changes',
  async ({ page }) => {
    await adminFixtures(page);
    const path = '/admin/collections/' + uuid(10);
    const first = 'Sắc màu mùa hè';
    const mine = 'Phim Việt tháng chín';
    const latest = 'Bản đã cập nhật';
    const record = { id: uuid(10), name: first, description: '', titleIds: [], status: 'DRAFT',
      revision: '1', homeRevision: '7' };
    let officialWrites = 0;
    await page.route('**/api/v1' + path, route => {
      if (route.request().method() !== 'GET') officialWrites++;
      return route.fulfill({ json: record });
    });
    const when = '2027-01-01T13:24:19Z';
    let draft = { version: '0', savedAt: null as string | null, payload: null as unknown };
    await page.route('**/api/v1/admin/editor-drafts?*', route => {
      const request = route.request();
      expect(new URL(request.url()).searchParams.get('slot')).toBe('editorial/' + uuid(10));
      if (request.method() === 'PUT') {
        const { expectedVersion, payload } = request.postDataJSON();
        expect(expectedVersion).toBe(draft.version);
        draft = { version: String(Number(draft.version) + 1), savedAt: when, payload };
      }
      return route.fulfill({ json: draft });
    });
    await page.goto(path);
    const input = page.getByLabel(t.name, { exact: true });
    await expect(input).toHaveValue(first);
    await input.focus();
    await input.evaluate(node => node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    await input.fill(mine);
    await input.evaluate((node, data) =>
      node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data })), mine);
    await expect(page.getByText(r.saved(when))).toBeVisible();
    expect(draft.payload).toMatchObject({ name: mine, item: { name: first, revision: '1' } });
    record.name = latest;
    record.revision = '2';
    await page.reload();
    await expect(page.getByText(r.available)).toBeVisible();
    await expect(input).toHaveCount(0);
    await page.getByRole('button', { name: r.resume }).press('Enter');
    await expect(page.getByRole('heading', { name: r.changed })).toBeFocused();
    const comparison = page.getByRole('group', { name: t.name, exact: true });
    await expect(comparison.getByText(first, { exact: true })).toBeVisible();
    await expect(comparison.getByText(mine, { exact: true })).toBeVisible();
    await expect(comparison.getByText(latest, { exact: true })).toBeVisible();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: test.info().outputPath('compare-' + width + '.png'), fullPage: true });
    }
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.evaluate(() => {
      document.body.style.zoom = '200%';
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
    await page.getByRole('radio', { name: t.name + ' · ' + r.mine }).press('Space');
    await page.getByRole('button', { name: r.apply }).press('Enter');
    await expect(input).toHaveValue(mine);
    expect(officialWrites).toBe(0);
  });

test('two tabs and a new browser session never overwrite a personal draft implicitly', async ({ page, browser }) => {
  const path = '/admin/collections/' + uuid(10);
  const when = '2027-01-01T09:00:00Z';
  let row = { version: '0', savedAt: null as string | null, payload: null as unknown };
  const writes: string[] = [];
  const open = async (tab: Page) => {
    await adminFixtures(tab);
    await tab.route('**/api/v1/admin/editor-drafts?*', route => {
      const request = route.request();
      expect(new URL(request.url()).searchParams.get('slot')).toBe('editorial/' + uuid(10));
      if (request.method() === 'GET') return route.fulfill({ json: row });
      expect(request.method()).toBe('PUT');
      const { expectedVersion, payload } = request.postDataJSON();
      writes.push(expectedVersion);
      if (expectedVersion !== row.version) {
        return route.fulfill({ status: 409, json: { code: 'EDITOR_DRAFT_CONFLICT', status: 409,
          message: 'Review the current draft', requestId: 'conflict', timestamp: when } });
      }
      row = { version: String(Number(row.version) + 1), payload, savedAt: when };
      return route.fulfill({ json: row });
    });
    await tab.goto(new URL(path, test.info().project.use.baseURL).href);
    return tab.getByLabel(t.name, { exact: true });
  };
  const input = await open(page);
  await expect(input).toBeVisible();
  const tab = await page.context().newPage();
  const second = await open(tab);
  await expect(second).toBeVisible();
  await second.fill('Bản của thẻ thứ hai');
  await expect(tab.getByText(r.saved(when))).toBeVisible();
  // Focus revalidation also detects the new revision, even before a competing auto-save.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(r.draftConflict)).toBeVisible();
  await expect(input).toHaveCount(0);
  await page.getByRole('button', { name: r.chooseRemote }).click();
  await expect(input).toHaveValue('Bản của thẻ thứ hai');
  await tab.close();
  const device = await browser.newContext({ extraHTTPHeaders: { 'X-Fixture-App': '1' } });
  try {
    const other = await device.newPage();
    const restored = await open(other);
    await expect(other.getByText(r.available)).toBeVisible();
    await expect(restored).toHaveCount(0);
    await other.getByRole('button', { name: r.resume }).click();
    await expect(restored).toHaveValue('Bản của thẻ thứ hai');
    expect(writes).toEqual(['0']);
  } finally {
    await device.close();
  }
});

for (const lost of ['POST', 'DELETE']) {
  test('reconciles an interrupted collection creation after reload when losing ' + lost, async ({ page }) => {
    await adminFixtures(page);
    const name = 'Mùa xuân trên biển';
    const item = { id: uuid(70), name, description: '', titleIds: [], status: 'DRAFT', revision: '0', homeRevision: '7' };
    const failure = { status: 504, json: { status: 504, code: 'UPSTREAM_TIMEOUT', message: 'Timeout',
      requestId: 'unknown', timestamp: '2027-01-01T00:00:00Z' } };
    let creates = 0;
    const attempts: string[] = [];
    let draft = { version: '0', savedAt: null as string | null, payload: null as unknown };
    await page.route('**/api/v1/admin/editor-drafts?*', route => {
      const request = route.request();
      if (request.method() === 'PUT') {
        const { payload, expectedVersion } = request.postDataJSON();
        expect(expectedVersion).toBe(draft.version);
        draft = { version: String(Number(draft.version) + 1), savedAt: '2027-01-01T00:00:00Z', payload };
      }
      if (request.method() === 'DELETE') {
        attempts.push('DELETE');
        return route.fulfill(failure);
      }
      return route.fulfill({ json: draft });
    });
    await page.route('**/api/v1/admin/collections*', route => {
      if (route.request().method() === 'POST') {
        expect(draft.payload).toMatchObject({ review: 'unknown', name });
        creates++;
        return route.fulfill(lost === 'POST' ? failure : { status: 201, json: item });
      }
      return route.fulfill({ json: { items: [item], page: 0, totalElements: 1, size: 20 } });
    });
    await page.goto('/admin/collections/new');
    await page.getByLabel(t.name, { exact: true }).fill(name);
    await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
    await page.getByRole('button', { name: t.saveDraft }).click();
    if (lost === 'DELETE') {
      await expect(page.getByText(r.cleanup)).toBeVisible();
      await expect(page.getByText(r.createdCollection, { exact: false })).toContainText(item.id);
    } else await expect(page.getByRole('heading', { name: r.unknown })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: r.resume }).click();
    await expect(page.getByRole('heading', { name: r.unknown })).toBeFocused();
    await expect(page.getByText(r.checkList)).toBeVisible();
    await expect(page.getByText(name + ' · ' + item.id, { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: r.apply })).toBeDisabled();
    expect(creates).toBe(1);
    expect(attempts).toEqual(lost === 'DELETE' ? ['DELETE'] : []);
  });
}

test('a draft conflict keeps unsent typing guarded across Studio navigation', async ({ page }) => {
  await adminFixtures(page);
  let changed = false;
  const path = '/admin/collections/' + uuid(10);
  const mine = 'Bản chưa đồng bộ của mình';
  await page.route('**/api/v1/admin/editor-drafts?*', route => {
    if (route.request().method() === 'PUT') {
      changed = true;
      return route.fulfill({ status: 409, json: { code: 'EDITOR_DRAFT_CONFLICT', status: 409,
        message: 'Review', requestId: 'conflict', timestamp: '2027-01-01T00:00:00Z' } });
    }
    return route.fulfill({ json: { version: changed ? '1' : '0', savedAt: changed ? '2027-01-01T00:00:00Z' : null,
      payload: changed ? { name: 'Bản mới hơn', titleIds: [], description: '', item: {
        id: uuid(10), name: 'Phim mùa hè', description: '', titleIds: [], status: 'DRAFT',
        revision: '1', homeRevision: '7'
      } } : null } });
  });
  await page.goto(path);
  await page.getByLabel(t.name, { exact: true }).fill(mine);
  await expect(page.getByText(r.draftConflict)).toBeVisible();
  await page.getByRole('link', { name: t.back }).click();
  await page.getByRole('button', { name: r.keep }).click();
  await expect(page).toHaveURL(/\/admin\/collections$/);
  await page.locator('main a[href="' + path + '"]').click();
  await expect(page).toHaveURL(path);
  await page.getByRole('button', { name: r.chooseHere }).click();
  await expect(page.getByLabel(t.name, { exact: true })).toHaveValue(mine);
});

test('9C Studio asks before reviving a kept SPA draft discarded on another device', async ({ page }) => {
  await adminFixtures(page);
  const path = '/admin/collections/' + uuid(10);
  const mine = 'Nháp ở máy này';
  const writes: string[] = [];
  let version = '0';
  let payload: unknown = null;
  await page.route('**/api/v1/admin/editor-drafts?*', route => {
    if (route.request().method() === 'PUT') {
      const data = route.request().postDataJSON();
      writes.push(data.expectedVersion);
      payload = data.payload;
      version = String(Number(version) + 1);
    }
    return route.fulfill({ json: { version, payload, savedAt: payload ? '2027-01-01T00:00:00Z' : null } });
  });
  await page.goto(path);
  const name = page.getByLabel(t.name, { exact: true });
  await name.fill(mine);
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  await page.getByRole('link', { name: t.back }).click();
  await page.getByRole('button', { name: r.keep }).click();
  await expect(page).toHaveURL(/\/admin\/collections$/);
  version = '2';
  payload = null;
  await page.locator('main a[href="' + path + '"]').click();
  await expect(page.getByText(r.emptyRemote)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(r.draftConflict)).toBeVisible();
  await page.clock.install();
  await page.clock.fastForward(1500);
  expect(writes).toEqual(['0']);
  await page.getByRole('button', { name: r.chooseHere }).click();
  await expect(name).toHaveValue(mine);
  await expect.poll(() => writes).toEqual(['0', '2']);
});

async function checkLayout(page: Page) {
  await page.addScriptTag({ content: axe.source });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const violations = await page.evaluate(async () => {
      const scanner = (window as Window & { axe?: typeof axe }).axe;
      if (!scanner) throw new Error('axe was not loaded');
      const result = await scanner.run({
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] },
        rules: { 'target-size': { enabled: true } }
      });
      return result.violations.map(rule => ({ rule: rule.id, targets: rule.nodes.map(node => node.target) }));
    });
    expect(violations).toEqual([]);
  }
}
