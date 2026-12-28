import { expect, test, type Page } from '@playwright/test';
import axe from 'axe-core';
import { editorial as t } from '../src/features/admin/editorialStrings';
import { vietnameseStrings as strings } from '../src/strings/vi';

test.use({ extraHTTPHeaders: { 'X-Fixture-App': '1' } });

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function adminFixtures(page: Page) {
  const titles = ['Ngày mùa', 'Biển tím', 'Trăng non', 'Phố vắng'].map((title, index) => ({
    id: uuid(index + 1), title, contentType: 'MOVIE', status: 'PUBLISHED', partLabel: null, posterUrl: null,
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
