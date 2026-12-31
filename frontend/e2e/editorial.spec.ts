import { expect, test, type Page } from '@playwright/test';
import axe from 'axe-core';
import { editorial as copy } from '../src/strings/editorial';
import { vietnameseStrings as strings } from '../src/strings/vi';

test.use({ extraHTTPHeaders: { 'X-Fixture-App': '1' } });

const id = (n: number) => '48d704b2-5e67-4eb7-9291-' + String(n).padStart(12, '0');
const titles = Array.from({ length: 21 }, (_, i) => ({
  id: id(i), title: 'Phim ' + i, slug: 'phim-' + i, description: '', releaseYear: 2025, posterUrl: null,
  status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null, genres: [], episodeCount: 1, playableEpisodeCount: 1,
  availability: 'PLAYABLE'
}));
const slides = titles.slice(0, 5).map(({ id: titleId, title }, i) => ({
  titleId, title, episodeId: id(i + 100), action: i ? 'WATCH' : 'RESUME', backdrop: null
}));
const collections = titles.map((_, i) => ({
  id: id(i + 200), name: 'Bộ ' + i, visibleCount: 21, posters: [null, null, null, null]
}));

function paged<T>(items: T[], page: number) {
  return { items: items.slice(page * 20, page * 20 + 20), totalElements: items.length, size: 20, page };
}

async function fixtures(page: Page) {
  const reads: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice('/api/v1'.length);
    if (path === '/auth/refresh') return route.fulfill({ json: {
      accessToken: 'fixture', expiresInSeconds: 900,
      user: { id: id(400), email: 'viewer@example.test', displayName: 'Viewer', roles: ['ROLE_USER'] }
    } });
    expect(!!route.request().headers().authorization).toBeTruthy();
    reads.push(path);
    const p = Number(url.searchParams.get('page'));
    const responses: Record<string, unknown> = {
      '/home/hero': slides,
      '/home/collections': collections.slice(0, 3).map(item => ({ ...item, items: titles.slice(0, 12) })),
      '/me/continue-watching': [],
      '/me/recommendations': { seed: null, items: [] },
      '/home/availability': { items: [] },
      '/collections': paged(collections, p),
      ['/collections/' + id(220)]: { ...collections[20], description: 'Gợi ý', members: paged(titles, p) },
      ['/titles/' + id(20)]: { ...titles[20], expectedEpisodeCount: null, completedPlayableEpisodeCount: 0,
        maturityRating: null, people: [], userRating: null, libraryStatus: null,
        episode: { id: id(120), titleId: id(20), ordinal: 1, displayLabel: '1',
          name: null, videoStatus: 'READY', progress: null } },
      ['/titles/' + id(20) + '/similar']: { items: [] },
      ['/titles/' + id(20) + '/collections']: paged(collections, p)
    };
    if (!(path in responses)) return route.fulfill({ status: 404, json: { code: 'TITLE_NOT_FOUND' } });
    await route.fulfill({ json: responses[path] });
  });
  return reads;
}

async function audit(page: Page) {
  await page.addScriptTag({ content: axe.source });
  const result = await page.evaluate(async () => {
    const scanner = (window as Window & { axe?: typeof axe }).axe;
    if (!scanner) throw new Error('axe was not loaded');
    const report = await scanner.run({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] },
      rules: { 'target-size': { enabled: true } }
    });
    return report.violations.map(({ id, nodes }) => [id, nodes.map(node => node.target)]);
  });
  expect(result).toEqual([]);
}

test('P26 Home, real keyboard order, motion and three pinned rails', async ({ page }) => {
  const reads = await fixtures(page);
  await page.goto('/home');
  const hero = page.getByRole('region', { name: copy.hero });
  const next = hero.getByRole('button', { name: copy.next });
  await expect(hero.locator('.hero-status > span')).toHaveText('1 / 5');
  await expect(hero.locator('.hero-status > span')).toHaveCSS('clip-path', 'none');
  const previous = hero.getByRole('button', { name: copy.previous });
  await expect(previous).toBeVisible();
  await page.locator('main h1').focus();
  await page.keyboard.press('Tab');
  await expect(previous).toBeFocused();
  await page.keyboard.press('Space');
  await expect(hero.getByRole('heading')).toHaveText('Phim 4');
  await page.keyboard.press('Tab');
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(next).toBeFocused();
  await expect(hero.getByRole('heading')).toHaveText('Phim 0');
  await page.keyboard.press('Tab');
  await expect(hero.getByRole('button', { name: copy.play })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(hero.getByRole('button', { name: copy.pause })).toBeFocused();
  await page.keyboard.press('Tab');
  const watch = hero.getByRole('link', { name: copy.RESUME });
  await expect(watch).toBeFocused();
  await expect(watch).toHaveAttribute('href', '/watch/' + id(100));
  await page.keyboard.press('Tab');
  await expect(hero.getByRole('link', { name: strings.viewer.detail })).toBeFocused();
  await expect(hero.getByRole('link')).toHaveCount(2);
  await expect(page.getByRole('heading', { name: /^Bộ \d/ })).toHaveText(['Bộ 0', 'Bộ 1', 'Bộ 2']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(hero.getByRole('button', { name: copy.play })).toHaveAttribute('aria-disabled', 'true');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(hero.getByRole('button', { name: copy.play })).toBeEnabled();
  expect(reads.some(path => path.includes('playback'))).toBe(false);
  await audit(page);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const center = await hero.evaluate(element => {
      const box = element.getBoundingClientRect();
      const marker = element.querySelector('.hero-indicators')!.getBoundingClientRect();
      return Math.abs(marker.left + marker.width / 2 - box.left - box.width / 2);
    });
    expect(center).toBeLessThan(1);
  }
  await expect(page.getByRole('link', { name: copy.more, exact: false })).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await audit(page);
});

test('P26 directory, detail and chips page independently and preserve Back', async ({ page }) => {
  await fixtures(page);
  await page.goto('/collections');
  const next = page.getByRole('button', { name: strings.common.next, exact: true });
  await next.click();
  await expect(page).toHaveURL(/collections\?page=1$/);
  await page.getByRole('link', { name: /Bộ 20/ }).click();
  await expect(page).toHaveURL(new RegExp('/collections/' + id(220) + '$'));
  await expect(page.getByText('Gợi ý')).toBeVisible();
  await next.click();
  await expect(page.getByRole('link', { name: /Phim 20/ })).toBeVisible();
  await audit(page);
  await page.getByRole('link', { name: /Phim 20/ }).click();
  const chips = page.getByRole('region', { name: copy.belongsTo });
  await expect(chips.getByRole('link')).toHaveCount(20);
  await next.click();
  await expect(chips.getByRole('link', { name: 'Bộ 20' })).toHaveAttribute('href', '/collections/' + id(220));
  await page.goBack();
  await expect(chips.getByRole('link')).toHaveCount(20);
  await page.goBack();
  await expect(page.getByRole('link', { name: /Phim 20/ })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('link', { name: /Phim 0/ })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/collections\?page=1$/);
  await expect(page.getByRole('link', { name: /Bộ 20/ })).toBeVisible();
  await audit(page);
});

test('P26 denied Hero image withdraws a stale slide and keeps its parent retry independent', async ({ page }) => {
  const reads = await fixtures(page);
  let calls = 0;
  const path = `/titles/${id(0)}/images/backdrop/${id(35)}/w320`;
  const backdrop = { version: id(35), variants: [{ id: 'w320', width: 320, height: 180, byteLength: 40, path }] };
  await page.route('**/home/hero', route => {
    calls++;
    if (calls === 1) return route.fulfill({ json: [{ ...slides[0], backdrop }] });
    if (calls === 2) return route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } });
    return route.fulfill({ json: [] });
  });
  await page.route('**/api/v1' + path, route => route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } }));
  await page.goto('/home');
  const hero = page.getByRole('region', { name: copy.hero });
  await expect(hero.getByRole('alert')).toContainText(copy.heroFailed);
  await expect(hero.locator('img')).toHaveCount(0);
  await expect(hero.locator('a[href^="/watch"]')).toHaveCount(0);
  await hero.getByRole('button', { name: strings.common.retry }).press('Enter');
  await expect(hero.getByRole('heading')).toHaveText(copy.explore);
  await expect(hero.getByRole('link')).toHaveAttribute('href', '/titles');
  expect(calls).toBe(3);
  expect(reads.filter(path => path === '/home/collections')).toHaveLength(1);
});

test('P26 one delayed slide can wait only one second past the boundary and a denied watch refreshes on Back',
  async ({ page }) => {
    await fixtures(page);
    const path = `/titles/${id(1)}/images/backdrop/${id(35)}/w320`;
    const backdrop = { version: id(35), variants: [{ id: 'w320', width: 320, height: 180, byteLength: 40, path }] };
    await page.route('**/episodes/' + id(101) + '/playback', route => route.fulfill({ status: 404, json: {
      status: 404, code: 'EPISODE_NOT_FOUND', message: 'Episode not found', timestamp: '2026-01-01T00:00:00Z'
    } }));
    let withdrawn = false;
    let reads = 0;
    let waiting = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/home/hero', route => {
      reads++;
      return route.fulfill({ json: withdrawn ? [] : [slides[0], { ...slides[1], backdrop }, slides[2]] });
    });
    await page.route('**/api/v1' + path, async route => {
      waiting = true;
      await held;
      await route.fulfill({ status: 503, json: { code: 'UNAVAILABLE' } });
    });
    await page.clock.install({ time: new Date('2026-12-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-12-01T00:00:10Z'));
    await page.goto('/home');
    const hero = page.getByRole('region', { name: copy.hero });
    await page.waitForLoadState('networkidle');
    await page.clock.runFor(100);
    await expect(hero.getByRole('heading')).toHaveText('Phim 0');
    await page.clock.runFor(400);
    await expect.poll(() => waiting).toBe(true);
    await page.clock.runFor(2150);
    await expect(hero.getByRole('heading')).toHaveText('Phim 0');
    await page.clock.runFor(1000);
    await expect(hero.getByRole('heading')).toHaveText('Phim 1');
    expect(reads).toBe(1);
    release();
    await page.clock.resume();
    await hero.getByRole('link', { name: copy.WATCH }).click();
    await expect(page.getByRole('heading', { name: strings.catalog.titleMissing })).toBeVisible();
    withdrawn = true;
    await page.goBack();
    await expect(hero.getByRole('heading')).toHaveText(copy.explore);
    await expect(hero.locator('img')).toHaveCount(0);
    await expect(hero.getByRole('link')).toHaveAttribute('href', '/titles');
    expect(reads).toBe(2);
  });

test('P26 a slow Hero leaves other rows usable, preserves its footprint and never delays a selected tab',
  async ({ page }) => {
    const reads = await fixtures(page);
    let release!: () => void;
    const slow = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/home/hero', async route => {
      await slow;
      await route.fulfill({ json: slides });
    });
    await page.goto('/home');
    const hero = page.getByRole('region', { name: copy.hero });
    await expect(hero.getByRole('status')).toBeAttached();
    await expect(page.getByRole('heading', { name: 'Bộ 0' })).toBeVisible();
    const before = await hero.boundingBox();
    const episodes = page.getByRole('tab').last();
    await episodes.click();
    await expect(episodes).toHaveAttribute('aria-selected', 'true');
    release();
    await expect(hero.getByRole('heading')).toHaveText('Phim 0');
    await expect(episodes).toHaveAttribute('aria-selected', 'true');
    expect((await hero.boundingBox())?.height).toBe(before?.height);
    expect(reads.filter(path => path === '/home/collections')).toHaveLength(1);
  });

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => {
    open = resolve;
  });
  return { open, wait };
}

for (const result of ['backdrop', 'empty', 'error']) {
  test('P26 a pending Hero reserves first image admission and releases posters on ' + result, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1080 });
    await fixtures(page);
    const metadata = gate();
    const transfers = gate();
    const order: string[] = [];
    const members = titles.slice(0, 6).map((movie, i) => ({
      ...movie,
      posterImage: { version: id(300 + i), variants: [{
        id: 'p192', width: 192, height: 288, byteLength: 40,
        path: '/titles/' + movie.id + '/images/poster/' + id(300 + i) + '/p192'
      }] }
    }));
    const backdrop = { version: id(307), variants: [{
      id: 'w320', width: 320, height: 180, byteLength: 40,
      path: '/titles/' + id(0) + '/images/backdrop/' + id(307) + '/w320'
    }] };
    await page.route('**/home/collections', route => route.fulfill({ json: [
      { ...collections[0], visibleCount: 6, items: members }
    ] }));
    await page.route('**/home/hero', async route => {
      await metadata.wait;
      if (result === 'error') return route.fulfill({ status: 503, json: {} });
      await route.fulfill({ json: result === 'empty' ? [] : [{ ...slides[0], backdrop }] });
    });
    await page.route('**/images/**', async route => {
      order.push(route.request().url().split('/images/')[1].split('/')[0]);
      await transfers.wait;
      await route.fulfill({ status: 503, json: {} });
    });
    try {
      await page.goto('/home');
      await expect(page.getByRole('heading', { name: 'Bộ 0' })).toBeVisible();
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(order).toEqual([]);
      metadata.open();
      await expect.poll(() => order.length).toBe(4);
      expect(order).toEqual([result === 'backdrop' ? 'backdrop' : 'poster', 'poster', 'poster', 'poster']);
    } finally {
      metadata.open();
      transfers.open();
    }
  });
}

for (const pins of [false, true]) {
  test('P26 Retry retains keyboard focus through loading and ' + (pins ? 'recovered pins' : 'empty watching'),
    async ({ page }) => {
      await fixtures(page);
      const retry = gate();
      let reads = 0;
      await page.route(pins ? '**/home/collections' : '**/me/continue-watching', async route => {
        if (!reads++) return route.fulfill({ status: 503, json: {} });
        await retry.wait;
        await route.fallback();
      });
      await page.goto('/home');
      const button = page.getByRole('alert').getByRole('button', { name: strings.common.retry });
      await button.focus();
      await page.keyboard.press('Enter');
      const loading = page.getByText(pins ? copy.loading : strings.progress.loading, { exact: true });
      await expect(loading).toBeAttached();
      const slot = page.locator('main [tabindex="-1"]:focus');
      await expect(slot).toContainText(pins ? copy.loading : strings.progress.loading);
      retry.open();
      await expect(loading).toHaveCount(0);
      await expect(slot).toContainText(pins ? 'Bộ 0' : copy.retryEmpty);
      await expect(slot).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: copy.more, exact: false }).first()).toBeFocused();
      if (!pins) await expect(page.getByText(copy.retryEmpty).first()).toBeHidden();
      expect(reads).toBe(2);
    });
}

async function withLibrary(page: Page, index = 0) {
  const writes: string[] = [];
  let status: string | null = null;
  let details = 0;
  await page.route('**/api/v1/titles/' + id(index), route => {
    details++;
    return route.fulfill({ json: {
      ...titles[index], completedPlayableEpisodeCount: 0, expectedEpisodeCount: null,
      maturityRating: null, people: [], userRating: null, libraryStatus: status,
      episode: { id: id(100 + index), titleId: id(index), ordinal: 1, displayLabel: '1',
        name: null, videoStatus: 'READY', progress: null }
    } });
  });
  await page.route('**/api/v1/me/library/' + id(index), route => {
    const request = route.request();
    writes.push(request.method());
    if (request.method() === 'PUT') expect(request.postDataJSON()).toEqual({ status: 'PLANNING' });
    status = request.method() === 'PUT' ? 'PLANNING' : null;
    return route.fulfill({ status: 204 });
  });
  function startWatching() {
    status = 'WATCHING';
  }
  return { writes, reads: () => details, startWatching };
}

test('Home quick view reads one chosen title and rechecks tracking before either save or removal', async ({ page }) => {
  const reads = await fixtures(page);
  const library = await withLibrary(page);
  const { writes } = library;
  await page.goto('/home');
  const card = page.getByRole('region', { name: 'Bộ 0' }).getByRole('listitem').first();
  const trigger = card.getByRole('button', { name: copy.preview + ' · Phim 0' });
  await expect(trigger).toBeVisible();
  expect(library.reads()).toBe(0);
  await expect(card.getByRole('link')).toHaveAccessibleDescription('2025');
  await expect(card.getByRole('button')).toHaveCount(1);
  await trigger.press('Enter');
  const preview = card.getByRole('group', { name: copy.preview });
  await expect(preview.getByRole('link', { name: copy.WATCH })).toHaveAttribute('href', '/watch/' + id(100));
  expect(library.reads()).toBe(1);
  expect(reads.some(path => path.startsWith('/titles/') || path.includes('/playback'))).toBe(false);
  await expect(page.locator('video')).toHaveCount(0);
  const save = preview.getByRole('button', { name: copy.save });
  const remove = preview.getByRole('button', { name: copy.remove });
  await save.press('Space');
  await expect(remove).toBeEnabled();
  const saved = card.getByRole('button', { name: copy.remove + ' · Phim 0' });
  await expect(saved).not.toHaveAttribute('aria-pressed');
  await expect(saved).toHaveAttribute('data-saved', 'true');
  await expect(saved).toHaveText('✓');
  expect(writes).toEqual(['PUT']);
  await remove.press('Enter');
  await expect(save).toBeEnabled();
  expect(writes).toEqual(['PUT', 'DELETE']);
  library.startWatching();
  await save.press('Enter');
  await expect(preview.getByText(copy.changed)).toBeVisible();
  await expect(preview.getByText(strings.library.statuses.WATCHING)).toBeVisible();
  await expect(card.getByRole('button')).toHaveCount(1);
  expect(writes).toEqual(['PUT', 'DELETE']);
  await trigger.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

for (const status of [403, 404]) {
  test('Home removes denied titles across stale rows and retains the selected tab on ' + status, async ({ page }) => {
    const reads = await fixtures(page);
    await page.route('**/api/v1/titles/' + id(0), route => route.fulfill({ status, json: {
      timestamp: '2026-12-30T00:00:00Z', status, code: 'TITLE_NOT_FOUND', message: 'Not found'
    } }));
    await page.route('**/me/recommendations', route => route.fulfill({ json: {
      seed: { titleId: id(12), displayTitle: 'Personal seed', reason: 'WATCHED' },
      items: titles.slice(0, 3).map(title => ({ title, kind: 'SIMILAR', reasons: { genres: ['A'], people: [] } }))
    } }));
    await page.goto('/home');
    const links = page.locator('a[href="/titles/' + id(0) + '"]');
    await expect(links).toHaveCount(5);
    await page.getByRole('tab').last().click();
    const trigger = page.getByRole('region', { name: 'Bộ 0' }).getByRole('button', {
      name: copy.preview + ' · Phim 0', exact: true
    });
    await trigger.press('Enter');
    await expect(page.getByRole('alert')).toHaveText(copy.unavailable);
    await expect(page.locator('main [tabindex="-1"]:focus')).toContainText('Bộ 0');
    await expect.poll(() => reads.filter(path => path === '/home/collections').length).toBe(2);
    await expect(links).toHaveCount(0);
    await expect(page.getByText(/Personal seed/)).toHaveCount(0);
    await expect(page.locator('.home-preview')).toHaveCount(0);
    await expect(page.locator('a[href="/watch/' + id(100) + '"]')).toHaveCount(0);
    await expect(page.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Bộ 0' }).getByRole('listitem')).toHaveCount(11);
  });
}

test('Home keeps a failed hide retryable and removes a denied title even after menu dismissal', async ({ page }) => {
  const reads = await fixtures(page);
  const refresh = gate();
  let recommendations = 0;
  await page.route('**/me/recommendations', async route => {
    if (++recommendations > 1) await refresh.wait;
    await route.fulfill({ json: {
      seed: { titleId: id(8), displayTitle: 'Phim 8', reason: 'WATCHED' },
      items: titles.slice(recommendations > 1 ? 10 : 9).map(title => ({
        title, kind: 'SIMILAR', reasons: { genres: ['A'], people: [] }
      }))
    } });
  });
  const progress = { episodeId: id(100), currentSeconds: 2, durationSeconds: 30, finished: false };
  const episode = { id: id(100), titleId: id(0), ordinal: 1, displayLabel: '1', name: null,
    videoStatus: 'READY', progress };
  await page.route('**/api/v1/me/continue-watching', route => route.fulfill({ json: [
    { title: titles[0], episode, progress, kind: 'RESUME' }
  ] }));
  const response = gate();
  let calls = 0;
  await page.route('**/me/continue-watching/' + id(0) + '/hidden', async route => {
    expect(route.request().method()).toBe('PUT');
    if (!calls++) return route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } });
    await response.wait;
    await route.fulfill({ status: 404, json: {
      timestamp: '2026-12-30T00:00:00Z', status: 404, code: 'TITLE_NOT_FOUND', message: 'Not found'
    } });
  });
  await page.goto('/home');
  const row = page.getByRole('region', { name: strings.viewer.watching, exact: true });
  await row.getByRole('button', { name: strings.library.more + ' · Phim 0' }).press('Enter');
  const hide = row.getByRole('button', { name: strings.library.hide });
  await hide.press('Enter');
  await expect(row.getByRole('alert')).toHaveText(strings.library.writeFailed);
  await expect(page.locator('a[href="/watch/' + id(100) + '"]')).toHaveCount(2);
  const personal = page.getByRole('region', { name: /Vì bạn đã xem Phim 8/ });
  const last = personal.getByRole('link', { name: 'Phim 20', exact: true });
  try {
    await hide.press('Enter');
    await expect.poll(() => calls).toBe(2);
    await page.keyboard.press('Escape');
    await expect(hide).toHaveCount(0);
    await personal.getByRole('link').first().press('End');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
    response.open();
    await expect.poll(() => recommendations).toBe(2);
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport();
  } finally {
    response.open();
    refresh.open();
  }
  await expect(page.getByRole('alert')).toHaveText(copy.unavailable);
  await expect.poll(() => reads.filter(path => path === '/home/collections').length).toBe(2);
  await expect(row).toHaveCount(0);
  await expect(personal.getByRole('listitem')).toHaveCount(11);
  await expect(last).toBeFocused();
  await expect(page.locator('a[href="/watch/' + id(100) + '"],a[href="/titles/' + id(0) + '"]')).toHaveCount(0);
  expect(calls).toBe(2);
});

test.describe('Home touch targets', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 844 } });

  test('Home hover on another poster respects keyboard focus until explicit selection', async ({ page }) => {
    await fixtures(page);
    await withLibrary(page);
    const next = await withLibrary(page, 1);
    await page.goto('/home');
    const cards = page.locator('.home-card');
    const first = cards.first();
    const second = cards.nth(1);
    await first.evaluate(card => card.scrollIntoView({ block: 'center' }));
    await first.locator('.preview-trigger').focus();
    await first.hover({ position: { x: 10, y: 12 } });
    const save = first.locator('.preview-save');
    await expect(save).toBeEnabled();
    const watch = first.getByRole('link', { name: copy.WATCH, exact: true });
    for (const control of [save, watch]) {
      await first.hover({ position: { x: 10, y: 12 } });
      await page.keyboard.press('Tab');
      await expect(control).toBeFocused();
      await second.hover({ position: { x: 10, y: 12 } });
      await page.waitForTimeout(800);
      expect(next.reads()).toBe(0);
      await expect(control).toBeFocused();
      await expect(page.locator('.home-preview')).toHaveCount(1);
    }
    await second.locator('.preview-trigger').tap();
    await expect(first.getByRole('group')).toHaveCount(0);
    await expect(second.locator('.preview-save')).toBeEnabled();
    expect(next.reads()).toBe(1);
  });

  test('Home keeps long part badges clear of Save at 320px', async ({ page }) => {
    await fixtures(page);
    const season = { ...titles[0], contentType: 'TV_SEASON', partLabel: 'Phần cuối cùng của mùa thứ hai' };
    await page.route('**/home/collections', route => route.fulfill({ json: [
      { ...collections[0], visibleCount: 4, items: [season, ...titles.slice(1, 4)] }
    ] }));
    await page.route('**/api/v1/titles/' + season.id, route => route.fulfill({ json: {
      ...season, completedPlayableEpisodeCount: 0, expectedEpisodeCount: null,
      maturityRating: null, people: [], userRating: null, libraryStatus: null
    } }));
    await page.goto('/home');
    const card = page.locator('.home-card').first();
    await card.locator('.preview-trigger').tap();
    const save = card.locator('.preview-save');
    await expect(save).toBeEnabled();
    await expect(save).toHaveCSS('width', '44px');
    await expect(save).toHaveCSS('height', '44px');
    const badge = card.locator('.part-label');
    await expect(badge).toHaveText(season.partLabel);
    const right = await badge.evaluate(element => element.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(await save.evaluate(element => element.getBoundingClientRect().left));
  });
});

test('Home supports deliberate hover, disabling hover and explicit touch without autoplay', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { 'X-Fixture-App': '1' } });
  try {
    const page = await context.newPage();
    await fixtures(page);
    const library = await withLibrary(page);
    await page.goto('/home');
    const card = page.locator('.home-card').first();
    const trigger = card.getByRole('button', { name: /Xem nhanh/ });
    await card.getByRole('link').hover();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.mouse.move(1, 1);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.mouse.move(1, 1);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: new RegExp(strings.layout.accountMenu) }).tap();
    const preference = page.getByRole('menuitemcheckbox', { name: copy.hover });
    await preference.tap();
    await expect(preference).not.toBeChecked();
    await preference.press('Escape');
    await card.getByRole('link').hover();
    await page.waitForTimeout(800);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.tap();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(card.getByRole('group')).toBeInViewport();
    const save = card.getByRole('button', { name: copy.save + ' · Phim 0' });
    await expect(save).toBeEnabled();
    // When the preview flips above the trigger it must clear the save button as well.
    await card.evaluate(element => element.scrollIntoView({ block: 'end' }));
    await expect.poll(() => save.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
    })).toBe(true);
    await save.tap();
    await expect(card.getByRole('button', { name: copy.remove + ' · Phim 0' })).toBeEnabled();
    expect(library.writes).toEqual(['PUT']);
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.locator('video')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } finally {
    await context.close();
  }
});
