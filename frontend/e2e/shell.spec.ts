import { revisionText as r } from '../src/strings/revision';
import { batchText as batch } from '../src/strings/batch';
import { studio } from '../src/strings/encodingStudio';
import { queue } from '../src/strings/encoding';
import { editorial } from '../src/strings/editorial';
import { workspace } from '../src/strings/adminWorkspace';
import { controls } from '../src/strings/playerControls';
import { vietnameseStrings as strings } from '../src/strings/vi';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import axe from 'axe-core';

test.use({ extraHTTPHeaders: { 'X-Fixture-App': '1' } });

const titleId = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const episodeId = '5f1e2d3c-4b5a-4968-8776-655443322110';
const title = {
  version: '5', id: titleId, title: 'The Night Train', slug: 'night-train',
  description: 'A passenger wakes up on a train travelling through the mountains.',
  releaseYear: 2025, posterUrl: null, genres: ['Drama'],
  status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null, episodeCount: 1,
  playableEpisodeCount: 0, availability: 'UNAVAILABLE'
};
const episode = {
  id: episodeId, titleId, ordinal: 1, displayLabel: '1', name: null, videoStatus: null, progress: null
};
const detail = { ...title, episode, expectedEpisodeCount: null, completedPlayableEpisodeCount: 0,
  maturityRating: null, people: [], userRating: null, libraryStatus: null };
const listing = { items: [title], page: { page: 0, size: 20, totalElements: 1, totalPages: 1 } };
const franchiseId = '7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';
const franchise = {
  version: '3', id: franchiseId, name: 'Night Trains', slug: 'night-trains', description: null, status: 'DRAFT',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z'
};
const onePage = { page: 0, size: 100, totalElements: 1, totalPages: 1 };
const adminGenres = [{ id: episodeId, name: 'Drama', slug: 'drama' }];
const adminEpisode = {
  version: '9', id: episodeId, titleId, ordinal: 1, displayLabel: '1', name: 'Departure', synopsis: null,
  videoStatus: null, status: 'PUBLISHED'
};

const batchId = (index: number) => '00000000-0000-4000-a000-' + String(index).padStart(12, '0');

async function videoFixture(page: Page, size = 35) {
  await signIn(page);
  const series = { ...detail, genres: adminGenres, contentType: 'TV_SEASON', title: 'Chuyến tàu dài xuyên Việt '.repeat(5),
    episode: null, partLabel: 'Mùa 3 · Phần 2', expectedEpisodeCount: size, episodeCount: size,
    franchiseRole: null, status: 'DRAFT' };
  const episodes = Array.from({ length: size }, (_, i) => ({ ...adminEpisode, ordinal: i + 1, id: batchId(i + 1),
    uploadTargetRevision: String(i + 1).padStart(64, '0'),
    displayLabel: String(i + 1), status: 'DRAFT', name: null, currentReadyAssetId: null }));
  const rows = episodes.map((item, index) => ({
    titleId, titleName: series.title, episodeId: item.id, episodeLabel: item.displayLabel, ordinal: item.ordinal,
    partLabel: series.partLabel, jobId: batchId(100 + index), id: batchId(200 + index), status: 'QUEUED',
    reasons: [], phase: 'WAITING', priority: 'NORMAL', effectivePriority: 'NORMAL', revision: 0, attempt: 1,
    newest: true, current: false, draftRequired: false, rank: index + 1, held: false,
    eligibleSeconds: 300, createdAt: '2026-01-01T00:00:00Z', retryEligible: false, superseded: false
  }));
  await page.route('**/api/v1/admin/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.split('/admin/')[1];
    const number = Number(url.searchParams.get('page') ?? 0);
    const id = url.searchParams.get('episodeId');
    if (path === 'encoding-queue') {
      const all = id ? [] : url.searchParams.get('view') === 'NEXT' ? rows : [...rows].reverse();
      return route.fulfill({ json: { items: all.slice(number * 20, number * 20 + 20), revision: 0, paused: false,
        counts: { QUEUED: all.length }, page: { page: number, size: 20, totalElements: all.length,
          totalPages: Math.ceil(all.length / 20) } } });
    }
    if (path === 'titles/' + titleId) return route.fulfill({ json: series });
    if (path === 'titles/' + titleId + '/episodes') {
      return route.fulfill({ json: { orderVersion: '8', items: episodes, page: { ...onePage, totalElements: episodes.length } } });
    }
    if (path.startsWith('episodes/')) {
      const item = episodes.find(row => path === 'episodes/' + row.id);
      if (item) return route.fulfill({ json: item });
    }
    return route.fallback();
  });
  return { series, episodes, rows };
}

const batchRoute = '/admin/titles/' + titleId + '/batch';
const uploadFiles = (count: number) => Array.from({ length: count }, (_, index) => ({
  name: 'E' + (index + 1) + '.mp4', mimeType: 'video/mp4', buffer: Buffer.from('synthetic')
}));

test('9B sends 35 ordered files once across SPA navigation and keeps the receipts', async ({ page }) => {
  test.setTimeout(120_000);
  const { episodes } = await videoFixture(page);
  const requests: string[] = [];
  let active = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/admin/episodes/*/video', async route => {
    expect(++active).toBe(1);
    expect(route.request().headers()['x-video-target-revision']).toBe(episodes[requests.length].uploadTargetRevision);
    requests.push(new URL(route.request().url()).pathname);
    await gate;
    active--;
    return route.fulfill({ status: 202, json: { videoAssetId: batchId(requests.length + 500), status: 'QUEUED' } });
  });
  await page.goto(batchRoute);
  await page.getByLabel(batch.choose).setInputFiles(uploadFiles(35));
  await page.getByRole('button', { name: batch.selectAll }).click();
  await page.getByRole('button', { name: batch.review }).first().click();
  expect(requests).toHaveLength(0);
  await expect(page.locator('.encoding-row')).toHaveCount(0);
  await page.getByRole('button', { name: batch.submit(35) }).press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole('main').getByRole('link', { name: queue.heading, exact: true }).click();
  const tray = page.getByRole('link', { name: new RegExp(batch.tray) });
  await expect(tray).toBeVisible();
  release();
  await expect(page.getByText(batch.tally(35, 35), { exact: true })).toBeVisible({ timeout: 75_000 });
  await tray.click();
  await expect(page.getByRole('heading', { name: batch.results })).toBeFocused();
  expect(requests).toEqual(episodes.map(row => '/api/v1/admin/episodes/' + row.id + '/video'));
  await page.getByRole('button', { name: batch.finish }).click();
});

test('9B rechecks the reviewed revision on POST and preserves the library filter through the tray', async ({ page }) => {
  const { series, episodes } = await videoFixture(page, 2);
  const library = '/admin/titles?page=2&find=night';
  await page.route('**/api/v1/admin/titles?*', route => route.fulfill({
    json: { items: [{ ...series, genres: title.genres }],
      page: { page: 1, size: 20, totalElements: 21, totalPages: 2 } }
  }));
  let uploads = 0;
  await page.route('**/api/v1/admin/episodes/*/video', route => {
    ++uploads;
    expect(route.request().headers()['x-video-target-revision']).toBe(episodes[0].uploadTargetRevision);
    return route.fulfill({ status: 409, json: { code: 'VIDEO_TARGET_CHANGED', status: 409,
      message: 'fixture', requestId: 'batch-change', timestamp: '2026-01-01T00:00:00Z' } });
  });
  await page.goto(library);
  await page.locator('a.studio-episodes').click();
  await page.locator('a[href="' + batchRoute + '"]').first().click();
  await page.getByLabel(batch.choose).setInputFiles(uploadFiles(2));
  await page.getByRole('button', { name: batch.selectAll }).click();
  await page.getByRole('button', { name: batch.review }).first().click();
  await page.getByRole('button', { name: batch.submit(2) }).click();
  await expect(page.getByText(studio.changed, { exact: false })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: queue.heading, exact: true }).click();
  await page.getByRole('link', { name: new RegExp(batch.tray) }).click();
  await page.getByRole('link', { name: queue.back, exact: true }).click();
  await expect(page.locator('main a[href="' + library + '"]')).toBeVisible();
  expect(uploads).toBe(1);
});

test('9B stops after the active body, keeps unknown receipts and never replays on reload', async ({ page }) => {
  await videoFixture(page, 2);
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/admin/episodes/*/video', async route => {
    count++;
    await gate;
    return route.fulfill({ status: 502, json: { status: 502, code: 'UPSTREAM_UNAVAILABLE', message: 'test',
      requestId: 'fixture-unknown', timestamp: '2026-01-01T00:00:00Z' } });
  });
  await page.goto(batchRoute);
  await page.getByLabel(batch.choose).setInputFiles(uploadFiles(2));
  await page.getByRole('button', { name: batch.selectAll }).click();
  await page.getByRole('button', { name: batch.review }).first().click();
  await page.getByRole('button', { name: batch.submit(2) }).click();
  await expect.poll(() => count).toBe(1);
  await page.getByRole('button', { name: batch.stop, exact: true }).click();
  await expect(page.getByText(batch.stopping, { exact: false })).toBeVisible();
  release();
  await expect(page.getByText('fixture-unknown', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: batch.retry })).toBeDisabled();
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.getByLabel(batch.choose)).toBeVisible();
  expect(count).toBe(1);
  await expect(page.locator('.encoding-row')).toHaveCount(0);
});

test('9B queue uses global rank, history and revision conflicts with the same filter', async ({ page }) => {
  await videoFixture(page);
  await page.route('**/api/v1/admin/encoding-queue/jobs/*', route => route.fulfill({
    status: 409, json: { status: 409, code: 'ENCODING_QUEUE_CONFLICT', timestamp: '2026-01-01T00:00:00Z', message: 'test' }
  }));
  await page.goto('/admin/queue?titleId=' + titleId);
  const first = page.locator('.encoding-row').first();
  await expect(first).toContainText(queue.position(35, '35'));
  await page.getByRole('button', { name: queue.next, exact: true }).click();
  await expect(first).toContainText(queue.position(1, '1'));
  await page.getByRole('button', { name: strings.common.next, exact: true }).click();
  await expect(first).toContainText(queue.rank(21));
  await first.getByRole('button', { name: queue.action.HOLD }).press('Enter');
  await page.getByRole('button', { name: queue.confirm, exact: true }).press('Enter');
  await expect(page.getByText(queue.result.CONFLICT, { exact: false }).first()).toBeVisible();
  await expect(first).toContainText(queue.rank(21));
  await expect(page.getByLabel(queue.title, { exact: true })).toHaveValue(titleId);
  expect(new URL(page.url()).searchParams.get('page')).toBe('1');
});

test('9B confirms exact failed assets, preserves partial results and never retries history', async ({ page }) => {
  const { rows } = await videoFixture(page, 3);
  rows.forEach((row, i) => Object.assign(row, { status: 'FAILED', phase: 'FAILED', rank: null,
    retryEligible: i !== 0, newest: i !== 0, superseded: i === 0, failureCode: 'STORAGE_ERROR' }));
  const calls: string[] = [];
  await page.route('**/api/v1/admin/video-assets/*/retry', route => {
    const id = route.request().url().split('/').at(-2)!;
    calls.push(id);
    return calls.length === 1 ? route.fulfill({ status: 202, json: { videoAssetId: id, status: 'QUEUED' } })
      : route.fulfill({ status: 409, json: { status: 409, code: 'VIDEO_NOT_RETRYABLE', message: 'conflict' } });
  });
  await page.goto('/admin/queue?status=FAILED');
  const boxes = page.getByRole('checkbox', { name: queue.select });
  await expect(boxes).toHaveCount(2);
  await boxes.first().press('Space');
  await boxes.last().press('Space');
  await page.getByRole('button', { name: queue.selected(2), exact: true }).press('Enter');
  await expect(page.getByText(rows[2].jobId, { exact: false }).filter({ visible: true })).toHaveCount(1);
  expect(calls).toEqual([]);
  await page.getByRole('button', { name: queue.confirm, exact: true }).press('Enter');
  await expect(page.getByText(queue.result.ACCEPTED, { exact: false }).first()).toBeVisible();
  await expect(page.getByText(queue.result.CONFLICT, { exact: false }).first()).toBeVisible();
  expect(calls).toEqual([rows[2].id, rows[1].id]);
});

test('9B holds a stale decision across two tabs and refreshes without replaying a control', async ({ page, context }) => {
  const { rows } = await videoFixture(page, 1);
  const other = await context.newPage();
  await fixtures(other);
  let revision = 0;
  const writes: number[] = [];
  for (const tab of [page, other]) {
    await tab.route('**/api/v1/admin/encoding-queue**', route => {
      if (route.request().method() === 'PUT') {
        const command = route.request().postDataJSON();
        writes.push(command.revision);
        if (command.revision !== revision) return route.fulfill({ status: 409, json: {
          status: 409, code: 'ENCODING_QUEUE_CONFLICT', timestamp: '2026-01-01T00:00:00Z', message: 'conflict'
        } });
        revision++;
        return route.fulfill({ json: { phase: 'WAITING', revision } });
      }
      return route.fulfill({ json: { items: [{ ...rows[0], revision, held: revision > 0,
        reasons: revision ? ['HELD'] : [], rank: revision ? null : 1 }],
        revision: 0, paused: false, counts: { QUEUED: 1 }, page: onePage } });
    });
    await tab.goto('/admin/queue?view=NEXT&titleId=' + titleId);
    await tab.getByRole('button', { name: queue.action.HOLD }).press('Enter');
    await expect(tab.getByRole('button', { name: queue.confirm, exact: true })).toBeVisible();
  }
  await other.getByRole('button', { name: queue.confirm, exact: true }).click();
  await expect(other.getByRole('button', { name: queue.action.RELEASE })).toBeVisible();
  await page.getByRole('button', { name: queue.confirm, exact: true }).click();
  await expect(page.getByText(queue.result.CONFLICT, { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: queue.action.RELEASE })).toBeVisible();
  await expect(page.getByLabel(queue.title, { exact: true })).toHaveValue(titleId);
  expect(writes).toEqual([0, 0]);
  await other.close();
});

test('9B discards file handles on sign-out in another tab before sending the next body', async ({ page, context }) => {
  await videoFixture(page, 2);
  const other = await context.newPage();
  await fixtures(other);
  await other.route('**/api/v1/auth/logout', route => route.fulfill({ status: 204 }));
  await other.goto('/admin/titles');
  let count = 0;
  let release!: () => void;
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/admin/episodes/*/video', async route => {
    count++;
    await hold;
    return route.fulfill({ status: 202, json: { videoAssetId: batchId(500), status: 'QUEUED' } });
  });
  await page.goto(batchRoute);
  await page.getByLabel(batch.choose).setInputFiles(uploadFiles(2));
  await page.getByRole('button', { name: batch.selectAll }).click();
  await page.getByRole('button', { name: batch.review }).first().click();
  await page.getByRole('button', { name: batch.submit(2) }).click();
  try {
    await expect.poll(() => count).toBe(1);
    await page.getByRole('main').getByRole('link', { name: queue.heading, exact: true }).click();
    const tray = page.getByRole('link', { name: new RegExp(batch.tray) });
    await expect(tray).toBeVisible();
    await other.getByRole('button', { name: strings.layout.accountMenu }).click();
    await other.getByRole('menuitem', { name: strings.auth.signOut }).click();
    await expect(tray).toHaveCount(0);
    await expect(page.getByLabel(strings.auth.email)).toBeVisible();
  } finally {
    release();
  }
  await other.close();
  expect(count).toBe(1);
});

test('9B rejects a reordered target after review and keeps unrelated files unsent', async ({ page }) => {
  const { episodes } = await videoFixture(page, 2);
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/video')) writes.push(request.url());
  });
  await page.goto(batchRoute);
  await page.getByLabel(batch.choose).setInputFiles(uploadFiles(2));
  await page.getByRole('button', { name: batch.selectAll }).click();
  await page.getByRole('button', { name: batch.review }).first().click();
  episodes[0].ordinal = 3;
  await page.getByRole('button', { name: batch.submit(2) }).click();
  await expect(page.getByText(studio.changed, { exact: false })).toBeVisible();
  await expect(page.getByText(batch.phase.queued, { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('9B Studio Vietnamese controls, queue, matching and review reflow through 200% text', async ({ page }) => {
  test.setTimeout(120_000);
  await videoFixture(page, 2);
  for (const [path, selector] of [
    ['/admin/titles/new', '#movie-title'], ['/admin/titles/' + titleId + '/episodes', 'dl'],
    ['/admin/titles/' + titleId + '/episodes/' + batchId(1) + '/video', '#movie-video-file'],
    ['/admin/queue?view=NEXT', '.encoding-row'], [batchRoute, '.encoding-row']
  ]) {
    await page.goto(path);
    if (path === batchRoute) {
      const inputs = uploadFiles(2);
      inputs.push({ ...inputs[0], name: 'Tên tập rất dài '.repeat(10) + '1080p.mp4' });
      await page.getByLabel(batch.choose).setInputFiles(inputs);
    }
    if (path.endsWith('episodes')) await expect(page.getByText(studio.created, { exact: true })).toBeVisible();
    else await expect(page.locator(selector).first()).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const size of ['100%', '200%']) {
        await page.evaluate(value => {
          document.documentElement.style.fontSize = value;
        }, size);
        await assertReflow(page);
        if (size === '100%' && [390, 1440].includes(width) && test.info().project.name === 'chromium') {
          const screen = path.split('?')[0].split('/').at(-1);
          await page.screenshot({ path: test.info().outputPath('studio-' + screen + '-' + width + '.png') });
        }
      }
    }
    if (path === batchRoute) {
      await page.getByRole('button', { name: batch.selectAll }).click();
      await page.getByRole('button', { name: batch.review }).first().click();
      await expect(page.getByRole('heading', { name: batch.review })).toBeFocused();
      await page.setViewportSize({ width: 320, height: 860 });
      await assertReflow(page);
      await page.getByRole('button', { name: batch.back }).click();
      await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(2);
    }
  }
});

async function fixtures(page: Page) {
  const snapshots = new Map<string, { version: string; savedAt: string | null; payload: unknown }>();
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh') {
      await route.fulfill({ json: {
        accessToken: 'fixture-synthetic-token', expiresInSeconds: 900,
        user: { id: titleId, email: 'admin@example.test', displayName: 'Fixture Admin', roles: ['ROLE_ADMIN'] }
      } });
      return;
    }
    if (path === '/api/v1/admin/editor-drafts') {
      const request = route.request();
      const params = new URL(request.url()).searchParams;
      const key = params.get('slot')!;
      const current = snapshots.get(key) ?? { version: '0', savedAt: null, payload: null };
      if (request.method() === 'GET') return route.fulfill({ json: current });
      const remove = request.method() === 'DELETE';
      const { payload, expectedVersion } = remove ? { payload: null, expectedVersion: params.get('expectedVersion') }
        : request.postDataJSON();
      expect(expectedVersion).toBe(current.version);
      const next = { payload, version: String(BigInt(current.version) + 1n),
        savedAt: remove ? null : '2027-01-01T00:00:00Z' };
      snapshots.set(key, next);
      return route.fulfill({ json: next });
    }
    const responses: Record<string, unknown> = {
      '/api/v1/titles': listing,
      '/api/v1/me/continue-watching': [],
      '/api/v1/me/lists': [],
      '/api/v1/home/hero': [],
      '/api/v1/home/collections': [],
      [`/api/v1/titles/${titleId}/collections`]: { items: [], page: 0, size: 20, totalElements: 0 },
      '/api/v1/home/availability': { items: [] },
      '/api/v1/me/recommendations': { seed: null, items: [] },
      '/api/v1/admin/titles': listing,
      '/api/v1/admin/genres': adminGenres,
      [`/api/v1/titles/${titleId}`]: detail,
      [`/api/v1/admin/titles/${titleId}`]: { ...detail, genres: adminGenres, franchiseRole: null },
      [`/api/v1/episodes/${episodeId}`]: { title, episode, synopsis: null },
      '/api/v1/admin/franchises': { items: [franchise], page: onePage },
      [`/api/v1/admin/franchises/${franchiseId}`]: {
        franchise, orderVersion: '8', items: [{ version: '5', id: titleId, title: title.title, status: 'PUBLISHED', franchiseRole: 'MAIN' }],
        page: onePage
      },
      [`/api/v1/admin/titles/${titleId}/episodes`]: { orderVersion: '8', items: [adminEpisode], page: onePage }
    };
    if (path === `/api/v1/episodes/${episodeId}/playback`) {
      await route.fulfill({ status: 409, json: {
        status: 409, code: 'VIDEO_NOT_READY', message: 'Video is not ready', timestamp: '2026-01-01T00:00:00Z'
      } });
    } else if (responses[path] !== undefined) {
      await route.fulfill({ json: responses[path] });
    } else {
      await route.fulfill({ status: 404, json: { code: 'NOT_FOUND', message: 'Fixture route not found' } });
    }
  });
}

function homeBrowse(page: Page) {
  // The empty availability panel has its own Browse link.
  return page.getByRole('link', { name: strings.viewer.browse, exact: true }).and(page.locator('main > div > section:first-of-type a'));
}

async function signIn(page: Page) {
  await fixtures(page);
  await page.goto('/login');
  await page.getByLabel(strings.auth.email).fill('admin@example.test');
  await page.getByLabel(strings.auth.password).fill('Fixture-password!');
  await page.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
  await expect(page.getByRole('button', { name: strings.layout.accountMenu })).toBeVisible();
  // The fixtures' bootstrap refresh can sign in before the form is sent, so the menu may show while the login request
  // still runs. Its navigation then moves focus to the new page, so keyboard steps wait for that first.
  await expect(page).toHaveURL(/\/home$/);
  await homeBrowse(page).click();
  await expect(page).toHaveURL(/\/titles$/);
  await expect(page.getByRole('heading', { name: strings.catalog.titles, level: 1 })).toBeFocused();
}

test('P05 library rating, keyboard, scopes, axe and reflow', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const t = strings.library;
  const writes: string[] = [];
  let rating: number | null = null;
  let deleted = false;
  await page.route('**/api/v1/me/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'PUT' && path === '/api/v1/me/library/' + titleId) {
      const { status } = route.request().postDataJSON();
      writes.push(status);
      return route.fulfill({ json: { titleId, status } });
    }
    if (route.request().method() !== 'GET') {
      writes.push(path);
      deleted = true;
      return route.fulfill({ status: 204 });
    }
    if (deleted) return route.fulfill({ json: {
      items: [], page: { page: 0, size: 20, totalElements: 0, totalPages: 0 }
    } });
    const untracked = new URL(route.request().url()).searchParams.get('view') === 'UNTRACKED';
    const row = { title, status: untracked ? null : 'PLANNING', userRating: rating, watchedEpisodeCount: 0,
      activityAt: '2026-01-01T00:00:00Z' };
    const history = { title: { ...title, contentType: 'TV_SEASON' }, episode,
      lastWatchedAt: '2026-01-01T00:00:00Z', completedAt: null };
    return route.fulfill({ json: { ...listing, items: [path.endsWith('/history') ? history : row] } });
  });
  await page.route('**/api/v1/titles/*/rating', async route => {
    rating = route.request().postDataJSON().rating;
    writes.push('rating');
    return route.fulfill({ json: { titleId, rating, ratedAt: '2026-01-01T00:00:00Z' } });
  });
  await page.getByRole('link', { name: t.nav, exact: true }).click();
  const trigger = page.getByRole('button', { name: new RegExp(t.score) });
  await expect(trigger).toBeVisible();
  const reflow = async () => {
    for (const width of [320, 390, 899, 900, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width >= 1280) await scan(page);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  };
  await reflow();
  await scan(page);
  const filter = page.getByRole('group', { name: t.filter });
  const chip = filter.getByRole('button', { name: t.unset });
  await chip.focus();
  await chip.press('Enter');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  const tracking = page.getByRole('button', { name: new RegExp(t.status) });
  await expect(tracking).toContainText(t.unset);
  await filter.getByRole('button', { name: t.all, exact: true }).click();
  await expect(tracking).toContainText(t.statuses.PLANNING);
  await tracking.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: t.statuses.WATCHING })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tracking).toBeFocused();
  await tracking.press('Enter');
  await page.keyboard.press('Enter');
  await expect(tracking).toBeFocused();
  expect(writes).toEqual([]);
  await trigger.press('Enter');
  const input = page.getByRole('textbox', { name: t.edit });
  await expect(input).toBeFocused();
  await page.getByRole('button', { name: '9', exact: true }).click();
  await expect(input).toHaveValue('9,0');
  await expect(page.getByText(t.comment(9))).toBeVisible();
  await reflow();
  await scan(page);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await input.fill('8.55');
  await input.press('Enter');
  await expect(page.getByText(t.invalid)).toBeVisible();
  expect(writes).toEqual([]);
  await input.fill('8,70');
  await input.press('Enter');
  await expect(trigger).toContainText('8,7');
  await expect(trigger).toBeFocused();
  expect(writes).toEqual(['rating']);
  await trigger.press('Enter');
  expect(await input.evaluate(node => node instanceof HTMLInputElement
    && node.selectionStart === 0 && node.selectionEnd === node.value.length)).toBe(true);
  await page.keyboard.press('Escape');
  await tracking.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(tracking).toContainText(t.statuses.COMPLETED);
  await expect(tracking).toBeFocused();
  expect(writes).toEqual(['rating', 'COMPLETED']);
  await page.getByRole('link', { name: t.tabs.history }).click();
  await expect(page.getByRole('heading', { level: 2, name: t.tabs.history })).toBeFocused();
  await page.getByRole('button', { name: new RegExp(t.more) }).click();
  await page.getByRole('button', { name: t.clearEpisode }).click();
  await expect(page.getByRole('dialog')).toContainText(t.clearInfo);
  await expect(page.getByRole('button', { name: strings.common.cancel })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: t.clearEpisode })).toBeFocused();
  await page.getByRole('button', { name: t.clearTitle }).click();
  await expect(page.getByRole('dialog')).toContainText(t.titleInfo);
  await page.getByRole('button', { name: t.confirm }).click();
  await expect.poll(() => writes[writes.length - 1]).toBe('/api/v1/me/history/titles/' + titleId);
  await expect(page.getByText(t.noHistory)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: t.title })).toBeFocused();
  await page.getByRole('button', { name: t.clear, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(t.allInfo);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: t.clear, exact: true })).toBeFocused();
});

test.describe('Library on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('9A keeps row actions reachable without obscuring partial progress', async ({ page }) => {
    await signIn(page);
    const t = strings.library;
    const series = { ...title, contentType: 'TV_SEASON', episodeCount: 14,
      playableEpisodeCount: 12, availability: 'PLAYABLE' };
    await page.route('**/api/v1/me/library?*', route => route.fulfill({ json: {
      page: listing.page, items: [{ title: series, status: 'WATCHING', userRating: null,
        watchedEpisodeCount: 1, activityAt: '2026-01-01T00:00:00Z' }]
    } }));
    await page.goto('/library');
    const bar = page.getByRole('progressbar', { name: t.episodes(1, 12) });
    await expect(bar).toHaveCSS('height', '4px');
    await expect(bar).toHaveJSProperty('position', 1 / 12);
    const row = page.getByRole('article');
    const more = row.getByRole('button', { name: new RegExp(t.more) });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const targets = await row.getByRole('button').evaluateAll(buttons => buttons.map(button => {
        const rect = button.getBoundingClientRect();
        return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
      }));
      expect(targets).toEqual([true, true, true]);
      await more.tap();
      await expect(row.getByRole('button', { name: t.reset })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    }
  });
});

test('9A keeps the current library link visible on narrow direct visits and keyboard navigation', async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route('**/api/v1/me/ratings?*', route => route.fulfill({ json: {
    items: [], page: { size: 20, page: 0, totalElements: 0, totalPages: 0 }
  } }));
  await page.goto('/library?tab=ratings');
  await expect(page.getByText(strings.library.noRatings)).toBeVisible();
  const active = page.locator('.library-tabs [aria-current=page]');
  await expect(active).toHaveText(strings.library.tabs.ratings);
  await expect(active).toBeInViewport({ ratio: 0.99 });
  await active.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('.library-tabs :focus')).toHaveText(strings.library.tabs.history);
  await page.keyboard.press('Enter');
  await expect(active).toHaveText(strings.library.tabs.history);
  await expect(active).toBeInViewport({ ratio: 0.99 });
});

test('P05 hiding the last resume card preserves keyboard focus and announces success', async ({ page }) => {
  await signIn(page);
  const t = strings.library;
  let hidden = false;
  await page.route('**/api/v1/me/**', async route => {
    if (route.request().method() === 'PUT') {
      expect(new URL(route.request().url()).pathname).toBe('/api/v1/me/continue-watching/' + titleId + '/hidden');
      hidden = true;
      return route.fulfill({ status: 204 });
    }
    const progress = { episodeId, currentSeconds: 32, durationSeconds: 300, finished: false };
    const item = { title: { ...title, playableEpisodeCount: 1, availability: 'PLAYABLE' },
      episode: { ...episode, videoStatus: 'READY', progress }, progress, kind: 'RESUME' };
    return route.fulfill({ json: hidden ? [] : [item] });
  });
  await page.getByRole('link', { name: t.nav, exact: true }).click();
  await page.getByRole('link', { name: t.tabs.resume }).click();
  const card = page.locator('main a[href^="/watch/"]');
  await expect(card).toHaveAttribute('href', '/watch/' + episodeId);
  await expect(page.locator('main a[href^="/titles/"]')).toHaveCount(0);
  await page.getByRole('button', { name: new RegExp(t.more) }).press('Enter');
  await expect(page.locator('main a[href^="/titles/"]')).toHaveAttribute('href', '/titles/' + titleId);
  await page.getByRole('button', { name: t.reset }).click();
  await expect(page.getByRole('dialog')).toContainText(t.resetInfo);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: t.reset })).toBeFocused();
  await page.getByRole('button', { name: t.hide }).press('Enter');
  await expect(page.getByText(t.noResume)).toBeVisible();
  await expect(page.getByText(t.hidden)).toBeVisible();
  await expect(page.getByRole('heading', { name: t.title, level: 1 })).toBeFocused();
});

async function scan(page: Page) {
  await page.addScriptTag({ content: axe.source });
  const issues = await page.evaluate(async () => {
    const scanner = (window as Window & { axe?: typeof axe }).axe;
    if (!scanner) throw new Error('axe was not loaded');
    const result = await scanner.run({
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] },
      rules: { 'target-size': { enabled: true } }
    });
    return result.violations.map(rule => ({ rule: rule.id, targets: rule.nodes.map(node => node.target) }));
  });
  expect(issues).toEqual([]);
}

test('search waits for IME and selects the correct same-name title by keyboard', async ({ page }, info) => {
  await signIn(page);
  const otherId = '5de14e0d-f577-415c-b900-4a42a686a839';
  const requests: unknown[] = [];
  await page.route('**/api/v1/search/suggestions', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(new URL(request.url()).search).toBe('');
    expect(request.headers().authorization).toBe('Bearer fixture-synthetic-token');
    requests.push(request.postDataJSON());
    await route.fulfill({ json: {
      query: '夜行列車',
      items: [titleId, otherId].map((id, index) => ({
        titleId: id, displayTitle: title.title, matchedName: '夜行列車', contentType: 'MOVIE',
        partLabel: `Phần ${index + 1}`, releaseYear: 2025, franchiseName: null
      }))
    } });
  });
  await page.route(`**/api/v1/titles/${otherId}`, (route) => route.fulfill({
    json: { ...detail, id: otherId, episode: { ...episode, titleId: otherId } }
  }));
  const input = page.getByRole('combobox', { name: strings.search.query });
  await input.focus();
  await input.evaluate((element: HTMLInputElement) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, '夜行');
    element.dispatchEvent(new InputEvent('input', { data: '夜行', bubbles: true, isComposing: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    element.form?.requestSubmit();
  });
  await page.waitForTimeout(350);
  expect(requests).toEqual([]);
  await expect(page).toHaveURL(/\/titles$/);
  await input.evaluate((element: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, '夜行列車');
    element.dispatchEvent(new CompositionEvent('compositionend', { data: '夜行列車', bubbles: true }));
    element.dispatchEvent(new InputEvent('input', { data: '夜行列車', bubbles: true }));
  });
  const options = page.getByRole('listbox', { name: strings.search.suggestions }).getByRole('option');
  await expect(options).toHaveCount(2);
  expect(requests).toEqual([{ q: '夜行列車' }]);
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  const second = options.nth(1);
  await expect(second).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id')) ?? '');
  await expect(second).toHaveCSS('box-shadow', /0px 0px 0px 2px inset/);
  await expect(options.first()).toHaveCSS('box-shadow', 'none');
  await assertSearchTargets(page);
  await scan(page);
  await captureSearchDesktop(page, info, 'suggestions');
  await second.hover();
  await expect(second).toBeVisible();
  await input.press('Escape');
  await expect(options).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.press('ArrowDown');
  await expect(options).toHaveCount(2);
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(second).toHaveCSS('outline-style', 'solid');
  await expect(second).toHaveCSS('outline-width', '2px');
  await expect(options.first()).toHaveCSS('outline-style', 'none');
  await expect(input).toHaveCSS('outline-style', 'solid');
  await expect(input).toBeFocused();
  await input.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/titles/${otherId}$`));
});

test('search keeps query, filters and paging in the fragment and opens result cards', async ({ page }, info) => {
  await signIn(page);
  await page.route('**/api/v1/search/suggestions', (route) => route.fulfill({
    json: { query: route.request().postDataJSON().q, items: [] }
  }));
  const requests: unknown[] = [];
  let releaseFirstResponse = () => {};
  const firstResponse = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  await page.route('**/api/v1/search?*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.method()).toBe('POST');
    expect([...url.searchParams.keys()]).toEqual(['page', 'size']);
    const body = request.postDataJSON();
    const pageNumber = Number(url.searchParams.get('page'));
    requests.push({ page: pageNumber, ...body });
    if (requests.length === 1) await firstResponse;
    await route.fulfill({ json: {
      query: body.q, approximate: true, items: [{ title, matchedName: null }],
      page: { page: pageNumber, size: 24, totalElements: 25, totalPages: 2 }
    } });
  });
  const input = page.getByRole('combobox', { name: strings.search.query });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await input.fill('Tàu đêm');
  await input.press('Enter');
  await expect(page.getByText(strings.search.loading)).toBeAttached();
  expect(await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running')))
    .toHaveLength(0);
  releaseFirstResponse();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.getByText(strings.search.approximate)).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('q')).toBe('Tàu đêm');
  await page.locator("summary").getByText("Năm phát hành").click();
  await page.getByLabel("Năm cụ thể", {exact:true}).fill("2025");
  await page.getByText("Loại phim", {exact:true}).click();
  await page.getByRole("checkbox", {name: strings.contentTypes.MOVIE}).check();
  await page.getByRole("button", {name:"Áp dụng"}).click();
  const filtered = {q:"Tàu đêm", year:2025, types:["MOVIE"], sort:"relevance"};
  await expect.poll(() => requests.at(-1)).toEqual({ page: 0, ...filtered });
  await page.getByRole('button', { name: strings.common.page(2), exact: true }).click();
  await expect.poll(() => requests.at(-1)).toEqual({ page: 1, ...filtered });
  await page.reload();
  await expect(page.getByText(strings.search.approximate)).toBeVisible();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('page')).toBe('2');
  await scan(page);
  await captureSearchDesktop(page, info, 'results');
  await page.setViewportSize({ width: 320, height: 840 });
  await assertSearchLayout(page);
  await assertSearchTargets(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const resizeStyle = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await assertSearchLayout(page);
  await resizeStyle.evaluate(element => element.parentNode?.removeChild(element));
  await page.addStyleTag({
    content: '* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; }'
  });
  await assertSearchLayout(page);
  await expect(page.getByRole('button', { name: strings.catalog.apply })).toBeVisible();
  await page.getByRole('link', { name: title.title }).click();
  await expect(page).toHaveURL(new RegExp(`/titles/${titleId}$`));
});

async function captureSearchDesktop(page: Page, info: TestInfo, state: string) {
  if (info.project.name !== 'chromium') return;
  for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: info.outputPath(`search-review-${state}-${width}x${height}.png`) });
  }
}

async function assertSearchLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => innerWidth));
  const submit = page.getByRole('button', { name: strings.search.heading, exact: true });
  const account = page.getByRole('button', { name: strings.layout.accountMenu });
  const buttonBox = (await submit.boundingBox())!;
  const accountBox = (await account.boundingBox())!;
  expect(accountBox.y >= buttonBox.y + buttonBox.height
    || accountBox.x >= buttonBox.x + buttonBox.width).toBe(true);
  await expect(submit).toHaveCSS('white-space', 'nowrap');
}

async function assertSearchTargets(page: Page) {
  const controls = page.locator('header input, header button, main input, main select, main button, main a')
    .or(page.getByRole('listbox', { name: strings.search.suggestions }).getByRole('option'))
    .filter({ visible: true });
  for (const control of await controls.all()) {
    const { width, height } = (await control.boundingBox())!;
    expect(Math.min(width, height), await control.evaluate(element => element.outerHTML.slice(0, 100)))
      .toBeGreaterThanOrEqual(24);
  }
}

test('cold login redirect and the retry banner keep Skip to content first', async ({ page }) => {
  await page.route('**/api/v1/auth/logout', route => route.fulfill({ status: 503 }));
  await page.addInitScript(() => {
    localStorage.setItem('vod.auth.marker.v2', JSON.stringify({
      version: 2, generation: 1, userId: null, logoutPending: true
    }));
  });
  await page.goto('/account');
  await expect(page).toHaveTitle(strings.auth.signIn + ' · Yuumé');
  await expect(page.getByRole('alert')).toContainText(strings.auth.signOutUnconfirmed);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: strings.layout.skip })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await scan(page);
});

test('a session restored under the open login form keeps the typed email and its focus', async ({ page }) => {
  await fixtures(page);
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/auth/refresh', async route => {
    await gate;
    await route.fallback();
  });
  await page.goto('/login');
  const email = page.getByLabel(strings.auth.email);
  await email.fill('admin@example.test');
  release();
  await expect(page.getByRole('button', { name: strings.layout.accountMenu })).toBeVisible();
  await expect(email).toHaveValue('admin@example.test');
  await expect(email).toBeFocused();
});

test('guest pages supply titles and clean accessibility scans', async ({ page }) => {
  for (const [path, title, heading] of [
    ['/', strings.layout.home, strings.layout.homeTitle],
    ['/login', strings.auth.signIn, strings.auth.signIn],
    ['/register', strings.auth.register, strings.auth.createAccount],
    ['/forbidden', strings.layout.accessForbidden, strings.layout.accessForbidden],
    ['/missing-fixture', strings.layout.notFound, strings.layout.notFound]
  ]) {
    await page.goto(path);
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
    await expect(page).toHaveTitle(`${title} · Yuumé`);
    await expect(page.getByRole('link', { name: 'Yuumé', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await scan(page);
  }
});

test('keyboard menu and dialogs preserve focus across viewer and admin shells', async ({ page }) => {
  await signIn(page);
  const trigger = page.getByRole('button', { name: strings.layout.accountMenu });
  await page.getByRole('link', { name: editorial.discover, exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: strings.library.nav, exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: strings.search.query })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: strings.search.heading, exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: strings.common.account })).toBeFocused();
  // The open menu is scanned in its own test.
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: strings.auth.signOut })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemcheckbox', { name: editorial.hover })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: strings.layout.admin })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle(strings.layout.adminTitles + ' · Yuumé');
  await expect(page.getByRole('heading', { name: 'Kho phim', level: 1 })).toBeFocused();
  // A heading that takes focus after keyboard navigation shows the focus ring (no focus:outline-none).
  await expect(page.getByRole('heading', { name: 'Kho phim', level: 1 })).not.toHaveCSS('outline-style', 'none');
  await expect(page.getByRole('link', { name: 'Kho phim', exact: true })).toHaveAttribute('aria-current', 'page');
  await scan(page);
  const more = page.getByRole('button', { name: workspace.actions(title.title, title.slug) });
  await more.focus();
  await page.keyboard.press('ArrowUp');
  const archive = page.getByRole('menuitem', { name: strings.catalog.archiveAction(title.title), exact: true });
  await expect(archive).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: strings.catalog.viewAction(title.title) })).toBeFocused();
  await page.keyboard.press('End');
  await expect(archive).toBeFocused();
  await scan(page);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: strings.catalog.archiveTitle(title.title) });
  await expect(dialog).toHaveAccessibleDescription(/night-train · 2025/);
  await expect(dialog.getByRole('button', { name: strings.common.cancel })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: strings.catalog.archive })).toBeFocused();
  await scan(page);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute('aria-expanded', 'false');

  let logoutRequests = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/v1/auth/logout') logoutRequests += 1;
  });
  await page.getByRole('link', { name: strings.catalog.editAction(title.title), exact: true }).click();
  await page.getByLabel(strings.catalog.title, { exact: true }).fill('Edited fixture');
  await trigger.focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: strings.auth.signOut })).toBeFocused();
  await page.keyboard.press('Enter');
  const guard = page.getByRole('dialog', { name: r.signOutPrompt });
  await expect(guard.getByRole('button', { name: strings.catalog.keepEditing })).toBeFocused();
  await scan(page);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(logoutRequests).toBe(0);
});

test('the open account menu passes the accessibility scan', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: strings.layout.accountMenu }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: strings.common.account })).toBeFocused();
  await scan(page);
});

test('9A Studio keeps page-local IME and history separate from server paging, filters and sort', async ({ page }) => {
  await fixtures(page);
  const queries: URLSearchParams[] = [];
  await page.route('**/api/v1/admin/titles?*', route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    const index = Number(params.get('page'));
    const items = Array.from({ length: index ? 4 : 20 }, (_, i) => ({
      ...title, id: titleId.slice(0, -3) + String(index * 20 + i).padStart(3, '0'),
      slug: 'ga-' + index + '-' + i, title: index && !i ? 'Đường về' : 'Chuyến tàu',
      status: params.get('status') ?? title.status
    }));
    return route.fulfill({ json: { items, page: { page: index, size: 20, totalElements: 24, totalPages: 2 } } });
  });
  await page.goto('/admin');
  await expect(page).toHaveURL('/admin/titles');
  const search = page.getByRole('searchbox', { name: workspace.find });
  await expect(page.getByText(workspace.matches(20, 20))).toBeVisible();
  await search.focus();
  await search.evaluate((element: HTMLInputElement) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, 'duow');
    element.dispatchEvent(new InputEvent('input', { data: 'duow', bubbles: true, isComposing: true }));
  });
  await expect(search).toHaveValue('duow');
  await expect(page).toHaveURL('/admin/titles');
  await expect(page.locator('tbody tr')).toHaveCount(20);
  await search.evaluate((element: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, 'duong');
    element.dispatchEvent(new CompositionEvent('compositionend', { data: 'duong', bubbles: true }));
    element.dispatchEvent(new InputEvent('input', { data: 'duong', bubbles: true }));
  });
  await expect(page.getByText(workspace.noMatches)).toBeVisible();
  await expect(page.getByText(workspace.matches(0, 20))).toBeVisible();
  expect(queries).toHaveLength(1);
  await page.getByRole('button', { name: strings.common.page(2), exact: true }).click();
  await expect(page).toHaveURL('/admin/titles?page=2&find=duong');
  await expect(page.getByText(workspace.matches(1, 4))).toBeVisible();
  await page.goBack();
  await expect(page.getByText(workspace.noMatches)).toBeVisible();
  await page.goForward();
  await expect(page.getByText('ga-1-0')).toBeVisible();
  await page.getByLabel(strings.catalog.sort).selectOption('title');
  await expect(page).toHaveURL('/admin/titles?sort=title&find=duong');
  await page.getByRole('button', { name: strings.common.next }).click();
  await page.getByRole('button', { name: strings.catalog.draft, exact: true }).click();
  await expect(page).toHaveURL('/admin/titles?status=DRAFT&sort=title&find=duong');
  await expect(page.getByText(workspace.noMatches)).toBeVisible();
  await page.getByRole('button', { name: workspace.clear }).click();
  await expect(search).toBeFocused();
  await expect(page).toHaveURL('/admin/titles?status=DRAFT&sort=title');
  await page.getByRole('button', { name: workspace.reset }).click();
  await expect(page).toHaveURL('/admin/titles');
  expect(queries.every(q => !q.has('find') && q.get('size') === '20')).toBe(true);
});

test.describe('9A Studio at touch widths', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test('admin navigation, duplicate identity and archive focus survive reflow', async ({ page }) => {
    await fixtures(page);
    const other = { ...title, id: franchiseId, slug: 'night-train-other', status: 'DRAFT', availability: 'PLAYABLE' };
    await page.route('**/api/v1/admin/titles?*', route => route.fulfill({ json: {
      items: [title, other], page: { ...listing.page, totalElements: 2 }
    } }));
    await page.goto('/admin/titles/new');
    const toggle = page.getByRole('button', { name: workspace.sectionsLabel });
    await toggle.tap();
    await page.getByRole('link', { name: workspace.library, exact: true }).tap();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('heading', { name: workspace.library })).toBeFocused();
    const trigger = page.getByRole('button', { name: workspace.actions(other.title, other.slug), exact: true });
    const row = page.getByRole('row').filter({ has: trigger });
    await expect(row.getByRole('link', { name: strings.catalog.editAction(other.title) }))
      .toHaveAccessibleDescription(other.slug);
    await trigger.tap();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: workspace.edit })).toBeFocused();
    await expect(menu.getByRole('menuitem', { name: workspace.video })).toHaveAttribute('href',
      `/admin/titles/${other.id}/episodes`);
    await expect(menu.getByRole('menuitem', { name: strings.catalog.viewAction(other.title) })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: strings.catalog.archiveAction(other.title) }).tap();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleDescription(/night-train-other · 2025/);
    await expect(dialog.getByRole('button', { name: strings.common.cancel })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await trigger.press('ArrowUp');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: strings.catalog.archiveAction(other.title) })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS('min-width', '44px');
    await toggle.tap();
    await page.getByRole('link', { name: workspace.library, exact: true }).press('Enter');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});

test('P31 Admin keeps duplicate titles and episodes distinct from the account menu to reload', async ({ page }) => {
  await fixtures(page);
  const films = [titleId, franchiseId].map((id, index) => ({
    ...title, id, title: 'Chuyến tàu', releaseYear: 2024, slug: 'uat-draft-' + (index ? 'b' : 'a'),
    status: 'DRAFT', contentType: 'TV_SEASON', episodeCount: index + 1
  }));
  const second = '9f1e2d3c-4b5a-4968-8776-655443322110';
  const episodes = [episodeId, second].map((id, index) => ({
    ...adminEpisode, id, titleId: franchiseId, ordinal: index + 1, displayLabel: 'SP1',
    name: index ? null : 'Gặp lại', status: 'DRAFT',
    currentReadyAssetId: index ? titleId : null, videoStatus: index ? 'READY' : null
  }));
  const requests: string[] = [];
  await page.route('**/api/v1/admin/titles**', route => {
    const url = new URL(route.request().url());
    requests.push(url.pathname);
    const json = url.pathname.endsWith('/episodes')
      ? { orderVersion: '8', items: episodes, page: { ...onePage, totalElements: 2 } }
      : url.pathname.endsWith('/titles')
        ? { items: films, page: { ...listing.page, totalElements: 2 } }
        : { ...detail, ...films[1], genres: adminGenres, franchiseRole: null, episode: undefined };
    return route.fulfill({ json });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: strings.layout.accountMenu }).click();
  await page.getByRole('menuitem', { name: strings.layout.admin }).click();
  const filter = page.getByRole('searchbox');
  await filter.pressSequentially('chuyen tau');
  await expect(filter).toHaveValue('chuyen tau');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await filter.fill('uat-draft-b');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  expect(requests).toEqual(['/api/v1/admin/titles']);
  await page.getByRole('link', { name: 'Tập phim', exact: true }).click();
  await expect(page).toHaveURL('/admin/titles/' + franchiseId + '/episodes');
  const rows = page.locator('main ol > li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole('link', { name: /Tải video lên/ }))
    .toHaveAttribute('href', `/admin/titles/${franchiseId}/episodes/${episodeId}/video`);
  await expect(rows.first().getByRole('button', { name: /^Xem thử/ })).toHaveCount(0);
  await expect(rows.last()).toContainText('Chưa đặt tên');
  await rows.last().getByRole('button', { name: /^Xem thử/ }).click();
  await expect(page).toHaveURL(new RegExp('episode=' + second + '&mode=preview'));
  await page.reload();
  const close = page.getByRole('button', { name: 'Quay lại danh sách tập' });
  await expect(close).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await close.click();
  await expect(rows.last().getByRole('button', { name: /^Xem thử/ })).toBeFocused();
  await page.goBack();
  await expect(filter).toHaveValue('uat-draft-b');
  await page.getByRole('link', { name: 'Kho phim', exact: true }).click();
  await expect(filter).toHaveValue('');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await page.goBack();
  await expect(filter).toHaveValue('uat-draft-b');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.goto(`/admin/titles/${franchiseId}/episodes?episode=${second}&mode=review`);
  await close.click();
  await expect(page).toHaveURL(`/admin/titles/${franchiseId}/episodes`);
  await expect(rows.last().getByRole('button', { name: /^Duyệt phụ đề/ })).toBeFocused();
});

test('P31 Admin carries the series origin through upload, reload, episode list and edit', async ({ page }) => {
  await fixtures(page);
  const part = { ...detail, genres: adminGenres, episode: undefined, contentType: 'TV_SEASON',
    franchise: { id: franchiseId, name: franchise.name, order: 1, orderVersion: '8' }, franchiseRole: 'MAIN' };
  await page.route(`**/api/v1/admin/titles/${titleId}`, route => route.fulfill({ json: part }));
  await page.route(`**/api/v1/admin/episodes/${episodeId}`, route => route.fulfill({ json: adminEpisode }));
  const seriesUrl = '/admin/franchises/' + franchiseId;
  await page.goto(seriesUrl);
  await page.getByRole('link', { name: title.title }).click();
  const back = page.getByRole('link', { name: 'Về loạt phim' });
  await expect(back).toHaveAttribute('href', seriesUrl);
  await page.getByRole('link', { name: 'Tập phim', exact: true }).click();
  await page.getByRole('link', { name: /^Tải video lên/ }).click();
  await expect(page).toHaveURL(`/admin/titles/${titleId}/episodes/${episodeId}/video`);
  await page.reload();
  await expect(back).toHaveAttribute('href', seriesUrl);
  await page.getByRole('link', { name: strings.admin.backToEpisodes }).click();
  await expect(back).toHaveAttribute('href', seriesUrl);
  await page.getByRole('link', { name: 'Thông tin', exact: true }).click();
  await page.getByRole('link', { name: strings.common.cancel, exact: true }).click();
  await expect(page).toHaveURL(seriesUrl);
});

test('archive confirmation scans clean while pending and after a recoverable error', async ({ page }) => {
  await signIn(page);
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**/api/v1/admin/titles/${titleId}?expectedVersion=5`, async route => {
    if (route.request().method() !== 'DELETE') {
      await route.fallback();
      return;
    }
    await gate;
    await route.fulfill({ status: 500, json: {
      status: 500, code: 'INTERNAL_ERROR', message: 'Fixture failure', timestamp: '2026-01-01T00:00:00Z'
    } });
  });
  await page.goto('/admin/titles');
  await page.getByRole('button', { name: workspace.actions(title.title, title.slug) }).click();
  await page.getByRole('menuitem', { name: strings.catalog.archiveAction(title.title), exact: true }).click();
  const dialog = page.getByRole('dialog', { name: strings.catalog.archiveTitle(title.title) });
  await dialog.getByRole('button', { name: strings.catalog.archive, exact: true }).click();
  await expect(dialog.getByRole('button', { name: strings.catalog.archivingShort })).toBeVisible();
  await scan(page);
  release();
  await expect(dialog.getByText(r.unknown, { exact: true })).toBeVisible();
  await scan(page);
});

test('the franchise archive dialog keeps focus while both actions are disabled', async ({ page }) => {
  await signIn(page);
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**/api/v1/admin/franchises/${franchiseId}?expectedVersion=3`, async route => {
    if (route.request().method() !== 'DELETE') {
      await route.fallback();
      return;
    }
    await gate;
    await route.fulfill({ status: 500, json: { status: 500, code: 'INTERNAL_ERROR', message: 'Fixture failure' } });
  });
  await page.goto(`/admin/franchises/${franchiseId}`);
  await page.getByRole('button', { name: strings.admin.archive, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: strings.admin.archive });
  const confirm = dialog.getByRole('button', { name: strings.admin.archive, exact: true });
  const cancel = dialog.getByRole('button', { name: strings.common.cancel, exact: true });
  try {
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(confirm).toBeDisabled();
    await expect(cancel).toBeDisabled();
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog).toBeFocused();
  } finally {
    release();
  }
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByText(r.unknown, { exact: true })).toBeVisible();
});

test('the shell refocuses the page when the loading heading is replaced', async ({ page }) => {
  await signIn(page);
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**/api/v1/titles/${titleId}`, async route => {
    await gate;
    await route.fulfill({ json: detail });
  });
  await page.locator('summary').getByText(strings.viewer.type, { exact: true }).click();
  await page.getByRole('checkbox', { name: strings.contentTypes.MOVIE, exact: true }).check();
  await page.getByRole('button', { name: strings.viewer.apply, exact: true }).click();
  await expect(page).toHaveURL(/types?=MOVIE/);
  await page.getByRole('link', { name: title.title }).first().press('Enter');
  await expect(page.getByRole('heading', { name: strings.catalog.details, level: 1 })).toBeFocused();
  release();
  await expect(page.getByRole('heading', { name: title.title, level: 1 })).toBeFocused();
});

test('a pending save keeps the movie form and its save button at full opacity', async ({ page }) => {
  await signIn(page);
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(`**/api/v1/admin/titles/${titleId}`, async route => {
    if (route.request().method() !== 'PUT') {
      await route.fallback();
      return;
    }
    await gate;
    await route.fulfill({ json: { ...detail, genres: adminGenres, version: '6' } });
  });
  await page.goto(`/admin/titles/${titleId}/edit`);
  await page.getByLabel(strings.catalog.title, { exact: true }).fill('Edited fixture');
  await page.getByRole('button', { name: strings.common.saveChanges }).click();
  const saving = page.getByRole('button', { name: strings.common.saving });
  await expect(saving).toBeDisabled();
  // UI-BRIEF section 4: disabled text uses the disabled-text token and is never dimmed with opacity.
  await expect(saving).toHaveCSS('opacity', '1');
  for (const fieldset of await page.locator('form fieldset').all()) {
    await expect(fieldset).toHaveCSS('opacity', '1');
  }
  release();
  await expect(saving).toHaveCount(0);
});

test('the franchise and episode admin pages render through fixture APIs and scan clean', async ({ page }) => {
  await signIn(page);
  await page.goto('/admin/franchises');
  await expect(page).toHaveTitle(strings.admin.franchises + ' · Yuumé');
  await expect(page.getByRole('heading', { name: strings.admin.franchises, level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: strings.admin.franchises, exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: franchise.name })).toBeVisible();
  await scan(page);
  await page.getByRole('button', { name: strings.admin.newFranchise }).click();
  await expect(page.getByRole('group', { name: strings.admin.newFranchise })).toBeVisible();
  await scan(page);

  await page.goto(`/admin/franchises/${franchiseId}`);
  await expect(page.getByRole('heading', { name: franchise.name, level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: title.title })).toBeVisible();
  await scan(page);

  await page.goto(`/admin/titles/${titleId}/episodes`);
  await expect(page).toHaveTitle(strings.admin.episodes + ' · Yuumé');
  await expect(page.getByRole('heading', { name: title.title, level: 1 })).toBeVisible();
  await expect(page.getByText(adminEpisode.name)).toBeVisible();
  await scan(page);
});

test('the admin rail stays outside the main region and hands focus to the destination', async ({ page }) => {
  await signIn(page);
  await page.goto('/admin/titles/new');
  await expect(page.locator('main nav')).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: strings.layout.skip })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Kho phim', exact: true })).not.toBeFocused();
  await page.getByRole('link', { name: 'Kho phim', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle(strings.layout.adminTitles + ' · Yuumé');
  await expect(page.getByRole('heading', { name: 'Kho phim', level: 1 })).toBeFocused();
});

test('the account menu leaves focus on its trigger or on the page when the menu goes away', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v1/auth/logout', route => route.fulfill({ status: 204 }));
  const trigger = page.getByRole('button', { name: strings.layout.accountMenu });
  await page.goto('/account');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: strings.common.account })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(trigger).toBeFocused();
  await page.goto('/no-such-page');
  await trigger.focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: strings.auth.signOut })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: strings.auth.signIn, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('viewer routes and admin form and upload shells render through fixture APIs', async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective === 'img-src') document.documentElement.dataset.blockedImage = 'true';
    });
  });
  await signIn(page);
  for (const [path, documentTitle, heading] of [
    ['/titles', strings.catalog.titles, strings.catalog.titles],
    [`/titles/${titleId}`, strings.catalog.details, title.title],
    [`/watch/${episodeId}`, strings.layout.watch, title.title],
    ['/continue-watching', strings.progress.continueWatching, strings.progress.continueWatching],
    ['/account', strings.settings.heading, strings.settings.heading],
    ['/admin/titles/new', strings.catalog.newTitle, strings.catalog.newTitle],
    [`/admin/titles/${titleId}/edit`, strings.catalog.editTitle, title.title],
    [`/admin/titles/${titleId}/video`, strings.upload.heading, title.title]
  ]) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${documentTitle} · Yuumé`);
    await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await expect(page.locator('html')).not.toHaveAttribute('data-blocked-image', 'true');
    await scan(page);
  }
});

test('admin status filter exposes its visible selection in normal and forced colours', async ({ page }) => {
  await signIn(page);
  await page.goto('/admin/titles');
  const filters = page.getByRole('group', { name: strings.catalog.movieStatus });
  const all = filters.getByRole('button', { name: strings.catalog.all, exact: true });
  const draft = filters.getByRole('button', { name: strings.catalog.draft, exact: true });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveCSS('box-shadow', /0px 0px 0px 2px inset/);
  await expect(draft).toHaveCSS('box-shadow', 'none');
  await draft.focus();
  await page.keyboard.press('Enter');
  await expect(draft).toHaveAttribute('aria-pressed', 'true');
  await expect(draft).toHaveCSS('background-color', 'rgb(57, 38, 56)');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('table', { name: strings.catalog.adminCaption })).toBeVisible();
  const heading = page.getByRole('heading', { level: 1, name: 'Kho phim' });
  await heading.focus();
  await expect(heading).toBeFocused();
  await expect(draft).not.toBeFocused();
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(draft).toHaveCSS('outline-style', 'solid');
  await expect(draft).toHaveCSS('outline-width', '2px');
  await expect(all).toHaveCSS('outline-style', 'none');
});

for (const phase of ['checking', 'sending', 'saving'] as const) {
  test(`native beforeunload can be dismissed while an upload is ${phase}`, async ({ page }) => {
    await signIn(page);
    if (phase !== 'checking') {
      await page.addInitScript(() => {
        const send = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function (body) {
          if (!(body instanceof FormData)) {
            send.call(this, body);
            return;
          }
          window.addEventListener('fixture-upload-body-sent', () => {
            this.upload.dispatchEvent(new ProgressEvent('load'));
          }, { once: true });
        };
      });
    }
    const path = `/admin/titles/${titleId}/video`;
    await page.route(`**/api/v1/admin/titles/${titleId}`, route =>
      route.fulfill({ json: { ...detail, genres: adminGenres, status: 'DRAFT', franchiseRole: null } }));
    await page.goto(path);
    const file = page.getByLabel(strings.upload.file);
    await expect(file).toBeEnabled();
    if (phase === 'checking') {
      // Leave only the submit-time preflight GET pending. The initial page detail is already loaded.
      await page.route(`**/api/v1/admin/titles/${titleId}`, () => undefined);
    }
    await file.setInputFiles({ name: 'fixture.mp4', mimeType: 'video/mp4', buffer: Buffer.from('fixture') });
    await page.getByRole('button', { name: strings.upload.button, exact: true }).click();
    const status = page.getByRole('status', { name: strings.upload.status });
    if (phase === 'saving') {
      await expect(status).toContainText(strings.upload.sent(0));
      await page.evaluate(() => window.dispatchEvent(new Event('fixture-upload-body-sent')));
    }
    const expectedStatus = {
      checking: strings.upload.checking, sending: strings.upload.sent(0), saving: strings.upload.saving
    };
    await expect(status).toContainText(expectedStatus[phase]);

    const prompt = page.waitForEvent('dialog');
    await page.evaluate(() => {
      window.setTimeout(() => window.location.reload(), 0);
    });
    const dialog = await prompt;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(status).toContainText(expectedStatus[phase]);
  });
}

test('shell reflows, keeps focus and selected indicators, and captures desktop fixtures', async ({ page }, info) => {
  await signIn(page);
  await page.goto('/admin/titles');
  await expect(page.getByText(title.title)).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: title.title });
  const titleLink = row.getByRole('link', { name: title.title, exact: true });
  await expect(titleLink).toHaveCSS('color', 'rgb(242, 239, 246)');
  await titleLink.hover();
  await expect(titleLink).toHaveCSS('color', 'rgb(243, 142, 182)');
  await expect(titleLink).toHaveCSS('text-align', 'left');
  await expect(titleLink).toHaveCSS('word-break', 'normal');
  const actions = row.getByRole('cell').last();
  const controls = actions.getByRole('link').or(actions.getByRole('button'));
  await expect(controls).toHaveCount(2);
  const statuses = row.locator('.studio-status');
  await expect(statuses).toHaveCount(2);
  for (const status of await statuses.all()) {
    await expect(status).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    expect(await status.evaluate(node => getComputedStyle(node, '::before').height)).toBe('6px');
  }
  for (const action of await controls.all()) {
    await expect(action).toHaveCSS('padding-left', '8px');
    await expect(action).toHaveCSS('padding-right', '8px');
  }
  for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    if (info.project.name === 'chromium') {
      await page.screenshot({ path: info.outputPath(`admin-shell-${width}x${height}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 320, height: 840 });
  await assertReflow(page);
  await expect(page.getByRole('button', { name: strings.layout.accountMenu })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  const resizeStyle = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await assertReflow(page);
  // Linux fonts run wider than Windows ones; a wide font makes every platform see what CI sees.
  const wideFont = await page.addStyleTag({ content: '* { font-family: Verdana, "DejaVu Sans", sans-serif !important; }' });
  await assertReflow(page);
  await wideFont.evaluate(element => element.parentNode?.removeChild(element));
  await resizeStyle.evaluate(element => element.parentNode?.removeChild(element));
  await page.addStyleTag({
    content: '* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; }'
  });
  await assertReflow(page);
  const selected = page.getByRole('link', { name: 'Kho phim', exact: true });
  // Owner decision 2026-11-29: no underlines; the current link carries a 2 px accent ring instead.
  await expect(selected).toHaveCSS('text-decoration-line', 'none');
  await expect(selected).toHaveCSS('box-shadow', /0px 0px 0px 2px inset/);
  await expect(page.getByRole('link', { name: 'Về trang xem phim', exact: true })).toHaveCSS('box-shadow', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  await page.keyboard.press('Tab');
  await selected.focus();
  await expect(selected).toHaveCSS('outline-style', 'solid');
  await expect(selected).toHaveCSS('border-top-style', 'solid');
  await expect(selected).toHaveCSS('border-top-width', '2px');
  expect(await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'running')))
    .toHaveLength(0);
});

test('admin form and upload keep actions visible when text grows and the viewport narrows', async ({ page }, info) => {
  await signIn(page);
  for (const [name, path, heading] of [
    ['admin-form', `/admin/titles/${titleId}/edit`, title.title],
    ['admin-upload', `/admin/titles/${titleId}/video`, title.title]
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    if (name === 'admin-form') {
      const remove = page.getByRole('button', { name: strings.catalog.removeGenre(title.genres[0]) });
      await expect(remove).toHaveCSS('min-height', '24px');
      await expect(remove).toHaveCSS('padding-left', '4px');
      await expect(remove).toHaveCSS('padding-top', '0px');
    }
    if (info.project.name === 'chromium') {
      for (const [width, height] of [[1280, 800], [1440, 900], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        await page.screenshot({ path: info.outputPath(`${name}-${width}x${height}.png`), fullPage: true });
      }
    }
    await page.setViewportSize({ width: 320, height: 840 });
    await assertReflow(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await assertReflow(page);
  }
});

async function assertReflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const nav = page.getByRole('navigation', { name: strings.layout.administration });
  const toggle = nav.getByRole('button', { name: workspace.sectionsLabel });
  if (await toggle.isVisible()) await toggle.click();
  const adminLinks = nav.getByRole('link');
  await expect(adminLinks).toHaveCount(4);
  await expect(nav.getByRole('link', { name: queue.heading })).toHaveAttribute('href', '/admin/queue');
  await expect(adminLinks.first()).toBeVisible();
  const controls = page.locator('header a, header button, main a, main button, main input, main select, main textarea')
    .or(adminLinks).or(toggle).filter({ visible: true });
  // Collect a single layout snapshot per viewport so all controls use the same font and geometry.
  const sizes = await controls.evaluateAll(elements => elements.map(element => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height, description: element.outerHTML.split('>')[0].slice(0, 100) };
  }));
  for (const { width, height, description } of sizes) {
    expect(width, description).toBeGreaterThanOrEqual(24);
    expect(height, description).toBeGreaterThanOrEqual(24);
  }
  if (await toggle.isVisible()) {
    await adminLinks.first().press('Escape');
    await expect(toggle).toBeFocused();
    await expect(adminLinks.first()).toBeHidden();
  }
}

test('P-CL2 private lists, keyboard, Browse context, multiple memberships and axe', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const t = strings.lists;
  const longName = 'W'.repeat(100);
  const lists = [
    { id: franchiseId, name: longName, itemCount: 0 },
    { id: episodeId, name: 'Gia đình', itemCount: 0 }
  ];
  let full = true;
  await page.route('**/api/v1/me/lists**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      const { name } = route.request().postDataJSON();
      expect(name).toBe('M'.repeat(100));
      lists.push({ id: titleId, name, itemCount: 0 });
      return route.fulfill({ status: 201, json: { ...lists[2], containsTitle: null } });
    }
    if (url.pathname.endsWith('/lists')) return route.fulfill({ json: lists.map(list => ({
      ...list, containsTitle: url.searchParams.get('titleId') === titleId ? !!list.itemCount : null
    })) });
    const row = lists.find(list => url.pathname.includes(list.id));
    if (!row) return route.abort();
    if (url.pathname.endsWith('/items')) {
      expect(url.search).toBe('?page=0&size=24');
      return route.fulfill({ json: { list: { ...row, containsTitle: null }, items: row.itemCount ? [{ title }] : [],
        page: { page: 0, size: 24, totalElements: row.itemCount, totalPages: row.itemCount } } });
    }
    expect(url.pathname.endsWith('/items/' + titleId)).toBe(true);
    if (full) {
      full = false;
      return route.fulfill({ status: 409, json: {
        code: 'LIST_LIMIT_REACHED', timestamp: '2026-01-01T00:00:00Z', message: 'Full', status: 409
      } });
    }
    row.itemCount = route.request().method() === 'PUT' ? 1 : 0;
    return route.fulfill({ status: 204 });
  });
  async function checkWidth() {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const dialog of await page.getByRole('dialog').all()) {
      expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    const name = page.getByText(longName).filter({ visible: true }).last();
    await expect(name).toBeVisible();
    expect(await name.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && element.scrollWidth <= element.clientWidth;
    })).toBe(true);
  }
  async function layouts(grid?: 'lists' | 'movies') {
    // 640 × 400 is the CSS viewport at 200% on 1280 × 800.
    for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 800], [1024, 768],
      [640, 400], [390, 844], [320, 800]]) {
      await page.setViewportSize({ width, height });
      await checkWidth();
      if (grid) {
        const columns = await page.locator(grid === 'lists' ? '.library-lists' : 'main ul:has(.home-card)').evaluate(element =>
          getComputedStyle(element).gridTemplateColumns.split(' ').length);
        const expected = width < 640 ? 1 : width <= 950 ? 2 : 3;
        expect(columns).toBe(grid === 'movies' ? expected * 2 : expected);
      }
      await scan(page);
    }
    const zoom = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await checkWidth();
    }
    await zoom.evaluate(node => node.parentNode?.removeChild(node));
  }
  await page.goto('/library?tab=lists');
  const first = page.getByRole('link', { name: new RegExp(longName) });
  await expect(first).toBeVisible();
  await layouts('lists');
  await page.getByRole('button', { name: new RegExp(longName) }).press('Enter');
  await page.getByRole('button', { name: t.rename }).press('Enter');
  await expect(page.getByRole('textbox', { name: t.name })).toHaveValue(longName);
  await checkWidth();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: t.delete }).press('Enter');
  await checkWidth();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await first.press('Enter');
  await expect(page.getByText(t.noFilms)).toBeVisible();
  await page.getByRole('link', { name: new RegExp(t.add) }).press('Enter');
  const movie = page.getByRole('link', { name: /The Night Train/ }).first();
  await expect(movie).toHaveAttribute('href', '/titles/' + titleId + '?list=' + franchiseId);
  const backToList = page.getByRole('link', { name: new RegExp(t.back) });
  const listUrl = '/library?tab=lists&list=' + franchiseId;
  await expect(backToList).toHaveAttribute('href', listUrl);
  await page.screenshot({ path: test.info().outputPath('browse-return.png') });
  await page.route('**/api/v1/search?*', route => {
    const request = route.request();
    expect(request.postDataJSON()).toEqual({ q: 'Night', sort: 'relevance' });
    expect(new URL(request.url()).search).toBe('?page=0&size=24');
    return route.fulfill({ json: { query: 'Night', approximate: false, items: [{ title, matchedName: null }],
      page: { page: 0, size: 24, totalElements: 1, totalPages: 1 } } });
  });
  const query = page.getByRole('combobox', { name: strings.search.query });
  await query.fill('Night');
  await query.press('Enter');
  await expect(page).toHaveURL(/\/search#/);
  await expect(backToList).toHaveAttribute('href', listUrl);
  await expect(movie).toHaveAttribute('href', '/titles/' + titleId + '?list=' + franchiseId);
  await page.screenshot({ path: test.info().outputPath('search-return.png') });
  await backToList.press('Enter');
  await expect(page.getByText(t.noFilms)).toBeVisible();
  await page.getByRole('link', { name: new RegExp(t.add) }).press('Enter');
  await expect(backToList).toHaveAttribute('href', listUrl);
  await movie.press('Enter');
  const browse = page.getByRole('navigation', { name: strings.series.breadcrumb })
    .getByRole('link', { name: strings.viewer.browse });
  await expect(browse).toHaveAttribute('href', '/titles?list=' + franchiseId);
  await browse.press('Enter');
  await expect(movie).toHaveAttribute('href', '/titles/' + titleId + '?list=' + franchiseId);
  await movie.press('Enter');
  const picker = page.getByRole('button', { name: t.pick });
  await picker.press('Enter');
  const boxes = page.getByRole('checkbox');
  await expect(boxes).toHaveCount(2);
  await layouts();
  await page.keyboard.press('Tab');
  await expect(boxes.first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('alert')).toHaveText(t.full);
  await expect(boxes.first()).not.toBeChecked();
  for (const box of await boxes.all()) {
    await box.press('Space');
    await expect(box).toBeChecked();
  }
  await boxes.last().press('Space');
  await expect(boxes.last()).not.toBeChecked();
  await expect(boxes.first()).toBeChecked();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: t.quick }).press('Enter');
  await dialog.getByRole('textbox').fill('M'.repeat(100));
  await checkWidth();
  await dialog.getByRole('button', { name: t.create, exact: true }).press('Enter');
  await expect(boxes).toHaveCount(3);
  await checkWidth();
  await expect(boxes.last()).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await page.getByRole('link', { name: new RegExp(t.back) }).press('Enter');
  await expect(page.getByText(t.range(1, 1, 1))).toBeVisible();
  await layouts('movies');
  await page.getByRole('button', { name: /Thao tác khác.*Night Train/ }).press('Enter');
  await scan(page);
  const bounds = await page.getByRole('button', { name: t.remove }).boundingBox();
  expect(bounds?.x).toBeGreaterThanOrEqual(0);
  expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1440, height: 900 });
  await scan(page);
  await page.getByRole('button', { name: t.remove }).press('Enter');
  await expect(page.getByText(t.noFilms)).toBeVisible();
  await expect(page.getByRole('heading', { name: strings.library.title, level: 1 })).toBeFocused();
});

test('M13 bulk preview, focus, draft confirmation, keyboard and reflow', async ({ page }) => {
  test.setTimeout(120_000);
  const text = strings.bulk;
  await signIn(page);
  const path = `/admin/titles/${titleId}`;
  await page.goto(path + '/episodes');
  await expect(page.getByRole('button', { name: strings.admin.edit })).toBeVisible();
  await expect(page.getByRole('button', { name: text.open })).toHaveCount(0);
  let submissions = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  const items = [{ ...adminEpisode, displayLabel: '8', status: 'ARCHIVED' }];
  await page.route('**/api/v1' + path + '**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith('/bulk')) {
      submissions++;
      const { episodes } = request.postDataJSON();
      await wait;
      const created = episodes.map((row: { displayLabel: string; name: string | null }, i: number) =>
        ({ ...adminEpisode, ...row, id: batchId(i + 2), ordinal: 2 + i, status: 'DRAFT' }));
      items.push(...created);
      return route.fulfill({ status: 201, json: { items: created } });
    }
    if (pathname.endsWith('/episodes')) return route.fulfill({ json: {
      orderVersion: '8', items, page: { ...onePage, totalElements: items.length }
    } });
    return route.fulfill({ json: {
      ...detail, genres: adminGenres, episode: undefined, contentType: 'TV_SEASON', status: 'DRAFT', expectedEpisodeCount: 3,
      franchise: { id: franchiseId, name: franchise.name, order: 1, orderVersion: '8' }, franchiseRole: 'SIDE_STORY'
    } });
  });
  await page.goto(path + '/edit');
  const role = page.getByLabel(strings.admin.partRole, { exact: true });
  await expect(role).toHaveValue('SIDE_STORY');
  await role.selectOption('SPECIAL');
  await page.getByRole('button', { name: strings.admin.resetRole }).click();
  await expect(role).toHaveValue('MAIN');
  await scan(page);
  await page.getByLabel(strings.admin.franchises, { exact: true }).selectOption('');
  await expect(role).toHaveCount(0);
  await page.goto(path + '/episodes');
  await page.getByRole('button', { name: text.open }).press('Enter');
  await expect(page.getByRole('radio', { name: text.range })).toBeFocused();
  const from = page.getByLabel(text.from, { exact: true });
  const to = page.getByLabel(text.to, { exact: true });
  await expect(from).toHaveValue('9');
  await from.fill('1');
  await to.fill('12');
  await to.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('row')).toHaveCount(7);
  await expect(page.getByRole('button', { name: text.create(12) + '…' })).toBeDisabled();
  await page.getByRole('link', { name: /Thứ tự 9/ }).press('Enter');
  await expect(page.locator('#bulk-row-7')).toBeFocused();
  await expect(page.getByRole('row')).toHaveCount(13);
  await page.getByRole('button', { name: text.collapse }).click();
  await from.fill('9');
  await to.fill('24');
  await page.getByLabel(text.preset).selectOption('OVA{n}');
  for (const width of [320, 390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await assertReflow(page);
    if (width === 320 || width === 1440) await scan(page);
  }
  await page.getByRole('radio', { name: text.paste }).check();
  await page.getByLabel(text.list, { exact: true }).fill('Gió đầu đông\n\nThư cũ\n');
  const open = page.getByRole('button', { name: text.create(3) + '…' });
  await open.press('Enter');
  const modal = page.getByRole('dialog');
  await expect(modal.getByRole('button', { name: strings.common.cancel })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.press('Enter');
  await scan(page);
  const post = page.waitForRequest(request => request.url().endsWith('/episodes/bulk'));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  expect((await post).postDataJSON()).toEqual({ expectedOrderVersion: '8', episodes: [
    { displayLabel: 'OVA9', name: 'Gió đầu đông' }, { displayLabel: 'OVA10', name: null },
    { displayLabel: 'OVA11', name: 'Thư cũ' }
  ] });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(modal).toBeVisible();
  expect(submissions).toBe(1);
  release();
  await expect(page.getByText(text.success(3, 'OVA9–OVA11'))).toBeVisible();
  // The archived first episode counts towards the plan, alongside the three new drafts.
  await expect(page.getByText(strings.series.warning(4, 3))).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByText('Thư cũ')).toBeVisible();
});

test('Home queues later rows until Continue Watching fails and keeps Retry in place', async ({ page }) => {
  await signIn(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/me/continue-watching', async route => {
    await pending;
    await route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } });
  });
  await page.goto('/home');
  await expect(page.getByText(strings.progress.loading)).toBeAttached();
  const tabs = page.getByRole('tablist');
  await expect(tabs).toBeHidden();
  const top = (locator: ReturnType<Page['locator']>) => locator.evaluate(el => el.getBoundingClientRect().top);
  const loadingTop = await top(page.getByText(strings.progress.loading).locator('..'));
  release();
  await expect(page.getByRole('alert')).toContainText(strings.viewer.cwFailed);
  await expect(page.getByRole('button', { name: strings.common.retry })).toBeEnabled();
  await expect(tabs).toBeVisible();
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText(strings.discovery.loadingPersonal)).toHaveCount(0);
  expect(await top(page.getByRole('alert'))).toBe(loadingTop);
});

test('P20b Home, Anime and M3 retain server order and recover independently', async ({page}, info) => {
  test.setTimeout(120000);
  await signIn(page);
  await page.addInitScript(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift")) return;
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput:boolean; value:number })[]) {
        if (!entry.hadRecentInput) document.documentElement.dataset.shifts =
          String(Number(document.documentElement.dataset.shifts ?? 0) + entry.value);
      }
    });
    observer.observe({type:"layout-shift", buffered:true});
  });
  const capture = async (name: string) => {
    const metrics = await page.evaluate(() => ({
      shifts: Number(document.documentElement.dataset.shifts ?? 0),
      images: (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
        .filter(entry => entry.initiatorType === "img").length
    }));
    await info.attach(name + "-metrics", {body:JSON.stringify(metrics),contentType:"application/json"});
    console.log(name, metrics);
    expect(metrics.images).toBe(0);
    expect(metrics.shifts).toBeLessThanOrEqual(0.1);
    for (const width of [320, 1280, 1440, 1920]) {
      await page.setViewportSize({width, height:900});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({path:info.outputPath(name + '-' + width + '.png')});
    }
    await scan(page);
  };
  let failed = true;
  await page.route('**/api/v1/me/continue-watching', route => {
    if (failed) return route.fulfill({status:503,json:{code:'SERVICE_UNAVAILABLE'}});
    const progress = {episodeId,currentSeconds:58,durationSeconds:200,finished:false};
    return route.fulfill({json:[{kind:'RESUME',title:{...title,availability:'PLAYABLE',playableEpisodeCount:1},
      episode:{...episode,videoStatus:'READY',progress},progress}]});
  });
  await page.goto('/home');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(homeBrowse(page)).toBeVisible();
  failed = false;
  await page.getByRole('button',{name:strings.common.retry}).click();
  const resume = page.locator('main a[href^="/watch/"]');
  await expect(resume).toHaveAttribute('href','/watch/' + episodeId);
  await capture('home');
  await resume.focus();
  await resume.press('Home');
  await expect(resume).toBeFocused();
  await page.route('**/api/v1/titles/genre-options', route => route.fulfill({json:[
    {id:episodeId,slug:'anime',name:'Anime'}, {id:titleId,slug:'drama',name:'Drama'}
  ]}));
  const calls: URLSearchParams[] = [];
  await page.route('**/api/v1/titles?*', route => {
    calls.push(new URL(route.request().url()).searchParams);
    const items = Array.from({length:24},(_,i) => ({...title,id:titleId.slice(0,-2)+String(i).padStart(2,'0'),
      title:title.title+' '+(24-i)}));
    return route.fulfill({json:{items,page:{page:0,size:24,totalElements:24,totalPages:1}}});
  });
  await page.getByRole('link',{name:'Anime',exact:true}).click();
  // Keep the pointer off the grid during resize. A 404 preview would refresh the list independently of M3.
  await page.mouse.move(0, 0);
  const cards = page.locator('main li a');
  await expect(cards).toHaveCount(24);
  expect(calls[0].get('requiredGenreId')).toBe(episodeId);
  expect(calls[0].get('size')).toBe('24');
  expect(calls[0].get('sort')).toBe('added');
  await expect(cards.first()).toContainText('Train 24');
  await capture('browse');
  await page.setViewportSize({width:1440,height:900});
  expect(await cards.evaluateAll(nodes => nodes.filter(n =>
    n.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length)).toBe(6);
  await page.locator('summary').getByText('Thể loại',{exact:true}).click();
  await page.getByRole('checkbox',{name:'Drama'}).check();
  await page.getByLabel('Ghép thể loại').selectOption('OR');
  await page.getByText('Bộ lọc nâng cao').click();
  await page.getByLabel('Điểm từ').fill('8.7');
  await page.getByLabel('Tiến độ xem').selectOption('IN_PROGRESS');
  expect(calls).toHaveLength(1);
  await scan(page);
  await page.getByText('Áp dụng',{exact:true}).click();
  await expect(cards).toHaveCount(24);
  await expect.poll(() => calls.length).toBe(2);
  expect(Object.fromEntries(calls[1])).toMatchObject({requiredGenreId:episodeId,genreId:titleId,
    genreMode:'OR',ratingMin:'8.7',progress:'IN_PROGRESS'});
  await page.getByText('Xóa bộ lọc').click();
  await expect.poll(() => calls.length).toBe(3);
  expect(calls[2].get('requiredGenreId')).toBe(episodeId);
  expect(calls[2].has('genreId')).toBe(false);
  await page.goto('/titles?anime=1&year=2025&sort=release-desc');
  const animeUrl = page.url();
  await page.route('**/api/v1/titles/' + titleId.slice(0, -2) + '00', route =>
    route.fulfill({json: {...detail, id: titleId.slice(0, -2) + '00',
      episode: {...episode, titleId: titleId.slice(0, -2) + '00'}}}));
  await cards.first().press('Enter');
  const crumbs = page.getByRole('navigation', {name: strings.series.breadcrumb});
  const anime = crumbs.getByRole('link', {name: strings.viewer.anime});
  await expect(anime).toHaveAttribute('href', '/titles?anime=1&year=2025&sort=release-desc');
  await anime.press('Enter');
  await expect(page).toHaveURL(animeUrl);
  await page.goto('/Titles/?anime=1&year=2025&sort=release-desc');
  await page.route('**/api/v1/titles/' + titleId.slice(0, -2) + '00', route =>
    route.fulfill({status: 404, json: {code: 'NOT_FOUND', message: 'Hidden'}}));
  await cards.first().press('Enter');
  await expect(page.getByRole('link', {name: strings.catalog.backToTitles}))
    .toHaveAttribute('href', '/titles?anime=1&year=2025&sort=release-desc');
  await page.goto('/titles/'+titleId);
  await expect(page.getByRole('heading',{name:title.title})).toBeVisible();
  await capture('detail');
});

test('9A follows the visible rows when tabbing the header and numbered pages', async ({ page }) => {
  await fixtures(page);
  await page.route('**/api/v1/titles?*', route => route.fulfill({ json: {
    items: [title], page: { page: 1, size: 24, totalElements: 276, totalPages: 12 }
  } }));
  await page.goto('/titles?page=2');
  await expect(page.getByRole('button', { name: strings.common.page(12), exact: true })).toBeVisible();
  for (const width of [390, 320, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const region of ['header', '.viewer-pagination']) {
      const controls = page.locator(region).locator(':is(a,button:enabled,input):visible');
      await controls.first().focus();
      const count = await controls.count();
      expect(count).toBeGreaterThanOrEqual(7);
      let previous = -Infinity;
      for (let i = 0; i < count; i++) {
        if (i) await page.keyboard.press('Tab');
        const control = controls.nth(i);
        await expect(control).toBeFocused();
        const center = await control.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return rect.y + rect.height / 2 + scrollY;
        });
        expect.soft(center, region + ' at ' + width).toBeGreaterThanOrEqual(previous - 2);
        previous = center;
      }
    }
  }
});

test('9A keeps the Search fragment private and returns to the selected result', async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const term = 'private-fixture';
  const series = { ...detail, contentType: 'TV_SEASON', episode: undefined,
    franchise: { id: franchiseId, name: franchise.name, order: 1 },
    people: [{ personId: franchiseId, name: 'Đỗ Thanh', role: 'DIRECTOR' }] };
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: series }));
  await page.route('**/api/v1/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, status: 'PUBLISHED' }, items: [{ ...series, franchiseRole: 'MAIN' }], page: onePage
  } }));
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: { items: [episode], page: onePage } }));
  const items = Array.from({ length: 24 }, (_, i) => ({
    title: { ...title, id: i === 16 ? titleId : titleId.slice(0, -3) + String(i).padStart(3, '0') },
    matchedName: null
  }));
  let reads = 0;
  page.on('request', request => {
    expect(request.url()).not.toContain(term);
    if (new URL(request.url()).pathname === '/api/v1/titles/' + titleId) reads++;
  });
  await page.route('**/api/v1/search?*', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({ q: term, sort: 'rating-desc' });
    return route.fulfill({ json: { query: term, approximate: false, items,
      page: { page: 1, size: 24, totalElements: 273, totalPages: 12 } } });
  });
  const fragment = '#q=' + term + '&sort=rating-desc&page=2';
  await page.goto('/search' + fragment);
  const card = page.locator('[data-result="' + titleId + '"]');
  await expect(page.getByRole('button', { name: strings.common.page(12), exact: true })).toBeVisible();
  await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
  const before = (await card.boundingBox())!.y;
  expect(reads).toBe(0);
  await card.press('Enter');
  await expect(page.locator('article h1')).toHaveText(title.title);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(term);
  const crumbs = page.getByRole('navigation', { name: strings.series.breadcrumb });
  for (const hash of ['#phan-heading', '#e-kip', '#danh-sach-tap']) {
    await page.locator('article a[href$="' + hash + '"]').press('Enter');
    await expect(page.locator(hash)).toBeFocused();
    await expect(crumbs.getByRole('button', { name: strings.search.heading })).toBeVisible();
  }
  await page.reload();
  await expect(page.locator('#danh-sach-tap')).toBeFocused();
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(term);
  await crumbs.getByRole('button', { name: strings.search.heading }).press('Enter');
  await expect(card).toBeFocused();
  expect(new URL(page.url()).hash).toBe(fragment);
  expect(Math.abs((await card.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await page.goForward();
  await expect(page.locator('article h1')).toHaveText(title.title);
  await page.reload();
  await expect(page.locator('article h1')).toHaveText(title.title);
  await expect(crumbs.getByRole('button', { name: strings.search.heading })).toBeVisible();
  await page.goBack();
  await expect(card).toBeFocused();
  expect(Math.abs((await card.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(card).toBeFocused();
  expect(new URL(page.url()).hash).toBe(fragment);
  expect(Math.abs((await card.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(term);
  // A card that was near the bottom of a tall viewport must still be visible after rotation.
  await card.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 540));
  await card.press('Enter');
  await expect(page.locator('article h1')).toHaveText(title.title);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goBack();
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
  // A fresh marker can reuse generation zero. Never restore another account's selection.
  await card.press('Enter');
  await expect(page.locator('article h1')).toHaveText(title.title);
  await page.evaluate(() => localStorage.removeItem('vod.auth.marker.v2'));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: {
    accessToken: 'fixture-synthetic-token', expiresInSeconds: 900,
    user: { id: episodeId, email: 'other@example.test', displayName: 'Other Viewer', roles: ['ROLE_USER'] }
  } }));
  await page.reload();
  await expect(page.locator('article h1')).toHaveText(title.title);
  await expect(crumbs.getByRole('button', { name: strings.search.heading })).toHaveCount(0);
});

test('9A leaves focus in the search field when results return during composition', async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/v1/search?*', route => route.fulfill({ json: {
    query: 'film', approximate: false, items: [{ title, matchedName: null }], page: onePage
  } }));
  await page.goto('/search#q=film');
  const card = page.locator('[data-result="' + titleId + '"]');
  await card.press('Enter');
  await expect(page.locator('article h1')).toHaveText(title.title);
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/search?*', async route => {
    await pending;
    await route.fallback();
  });
  const request = page.waitForRequest('**/api/v1/search?*');
  await page.goBack();
  await request;
  const input = page.getByRole('combobox', { name: strings.search.query });
  await input.focus();
  await input.dispatchEvent('compositionstart');
  release();
  await expect(card).toBeVisible();
  await expect(input).toBeFocused();
  await input.dispatchEvent('compositionend');
});

test('9A corrects a stale search page without discarding an in-progress query', async ({ page }) => {
  await fixtures(page);
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/search?*', async route => {
    const index = Number(new URL(route.request().url()).searchParams.get('page'));
    if (index === 1) await pending;
    await route.fulfill({ json: {
      query: 'film', approximate: false, items: index ? [] : [{ title, matchedName: null }],
      page: { ...onePage, size: 24, page: index }
    } });
  });
  const request = page.waitForRequest('**/api/v1/search?*');
  await page.goto('/search#q=film&page=2');
  await request;
  const input = page.getByRole('combobox', { name: strings.search.query });
  await input.focus();
  await input.dispatchEvent('compositionstart');
  await input.fill('Mùa hạ');
  release();
  await expect(page.locator('[data-result="' + titleId + '"]')).toBeVisible();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('page')).toBe('1');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Mùa hạ');
  await input.dispatchEvent('compositionend');
});

test('9A restores a surviving result after its page disappears', async ({ page }) => {
  await fixtures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  let shrunk = false;
  const items = Array.from({ length: 24 }, (_, i) => ({
    title: { ...title, id: i === 12 ? titleId : titleId.slice(0, -3) + String(i).padStart(3, '0') },
    matchedName: null
  }));
  await page.route('**/api/v1/search?*', route => {
    const index = Number(new URL(route.request().url()).searchParams.get('page'));
    return route.fulfill({ json: {
      query: 'film', approximate: false, items: shrunk && index ? [] : items,
      page: { page: index, size: 24, totalElements: shrunk ? 24 : 48, totalPages: shrunk ? 1 : 2 }
    } });
  });
  await page.goto('/search#q=film&page=2');
  const card = page.locator('[data-result="' + titleId + '"]');
  await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const top = (await card.boundingBox())!.y;
  await card.press('Enter');
  await expect(page.locator('article h1')).toHaveText(title.title);
  shrunk = true;
  await page.goBack();
  await expect(card).toBeFocused();
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('page')).toBe('1');
  expect(Math.abs((await card.boundingBox())!.y - top)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain('film');
});

test('S4 uses a newly playable episode even when Detail still reports zero', async ({ page }) => {
  await fixtures(page);
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: {
    ...detail, contentType: 'TV_SEASON', episode: undefined, playableEpisodeCount: 0
  } }));
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: [{ ...episode, videoStatus: 'READY', synopsis: null }], page: onePage
  } }));
  await page.goto('/titles/' + titleId);
  await expect(page.locator('#danh-sach-tap a.episode-link')).toHaveAttribute('href', '/watch/' + episodeId);
  await expect(page.locator('a.episode-action')).toHaveAttribute('href', '/watch/' + episodeId);
});

test('S4 loads parts and episodes independently, retries and keeps hidden gaps out of the CTA', async ({ page }) => {
  await signIn(page);
  const t = strings.series;
  const ref = { id: franchiseId, name: 'Chuyến đi', order: 1 };
  const series = { ...detail, contentType: 'TV_SEASON', franchise: ref, episode: undefined,
    expectedEpisodeCount: 10, completedPlayableEpisodeCount: 1, episodeCount: 2,
    playableEpisodeCount: 2, availability: 'PLAYABLE' };
  const start = { ...episode, videoStatus: 'READY', name: 'Ga đầu', synopsis: null,
    progress: { episodeId, currentSeconds: 60, durationSeconds: 60, finished: true, lastPlayedAt: '2026-01-01T00:00:00Z' } };
  const later = { ...episode, id: franchiseId, durationSeconds: 92, ordinal: 3, displayLabel: '3',
    videoStatus: 'READY', synopsis: null };
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let reads = 0;
  let available = false;
  await page.route('**/api/v1/episodes/' + episodeId + '/playback', route => route.fulfill({ json: {
    attempt: '1', markerRevision: '0',
    episodeId, titleId, videoAssetId: episodeId, hlsManifestUrl: '/hls/video-assets/' + episodeId + '/master.m3u8',
    status: 'READY', activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', progressGeneration: 0, nextEpisodeUnavailable: !available,
    nextEpisode: available ? { episodeId: franchiseId, displayLabel: '3' } : null
  } }));
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: series }));
  await page.route('**/api/v1/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, status: 'PUBLISHED' }, items: [{ ...series, franchiseRole: 'SPIN_OFF' }], page: onePage
  } }));
  await page.route('**/api/v1/titles/*/episodes?*', async route => {
    reads++;
    if (reads <= 2) {
      await gate;
      return route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR' } });
    }
    return route.fulfill({ json: { items: [start, later], page: { ...onePage, totalElements: 2 } } });
  });
  await page.goto('/titles/' + titleId);
  await expect(page.getByText(t.loadingEpisodes).first()).toBeVisible();
  await expect(page.getByText(t.progress(1, 2))).toBeVisible();
  release();
  await expect(page.getByText(t.failedEpisodes)).toBeVisible();
  await page.getByRole('button', { name: strings.common.retry }).press('Enter');
  await expect(page.getByRole('link', { name: 'Xem lại tập 1' })).toHaveAttribute('href', '/watch/' + episodeId);
  await expect(page.getByText(t.blocked)).toBeVisible();
  await expect(page.getByRole('link', { name: /Tập tiếp theo/ })).toHaveCount(0);
  await expect(page.getByText(/Chưa xem · 1:32/)).toBeVisible();
  const more = page.getByRole('button', { name: new RegExp(strings.library.more) });
  await more.press('Enter');
  await page.keyboard.press('Tab');
  const reset = page.getByRole('button', { name: strings.library.reset });
  await expect(reset).toBeFocused();
  await reset.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(strings.library.resetInfo);
  await page.keyboard.press('Escape');
  await expect(reset).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: t.clearPart })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(strings.library.titleInfo);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: t.clearPart })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  available = true;
  await page.reload();
  await expect(page.getByRole('link', { name: /Tập tiếp theo/ })).toHaveAttribute('href', '/watch/' + franchiseId);
  // Completion of all playable rows is independent of whether the next ordinal is blocked.
  series.completedPlayableEpisodeCount = 2;
  available = false;
  const last = { ...later, progress: { ...start.progress, episodeId: later.id,
    lastPlayedAt: '2026-01-01T00:00:00.123900Z' } };
  let blocked = true;
  let failRead = true;
  let respond!: () => void;
  const waiting = new Promise<void>(resolve => {
    respond = resolve;
  });
  await page.route('**/api/v1/episodes/' + later.id + '/playback', async route => {
    await waiting;
    if (failRead) return route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } });
    return route.fulfill({ json: {
      episodeId: later.id, titleId, videoAssetId: episodeId,
      attempt: '1', markerRevision: '0',
      hlsManifestUrl: '/hls/video-assets/' + episodeId + '/master.m3u8',
      activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      progressGeneration: 0, nextEpisodeUnavailable: blocked, nextEpisode: null
    } });
  });
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: [start, last], page: { ...onePage, totalElements: 2 }
  } }));
  await page.reload();
  const replay = page.getByRole('link', { name: 'Xem lại tập 3' });
  await expect(replay).toBeVisible();
  respond();
  const retrySuccessor = page.getByRole('button', { name: new RegExp(t.retry) });
  await expect(retrySuccessor).toBeVisible();
  await expect(replay).toBeVisible();
  failRead = false;
  await retrySuccessor.press('Enter');
  await expect(page.getByText(t.blocked)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Xem lại tập 3' })).toHaveAttribute('href', '/watch/' + later.id);
  blocked = false;
  const checked = page.waitForResponse(r => r.url().endsWith('/episodes/' + later.id + '/playback'));
  await page.reload();
  await checked;
  await expect(page.getByRole('link', { name: 'Xem lại tập 1' })).toBeVisible();
  await expect(page.getByText(t.blocked)).toHaveCount(0);
  series.completedPlayableEpisodeCount = 0;
  start.progress = { ...start.progress, finished: false, lastPlayedAt: '2026-01-01T00:00:00.123950Z' };
  last.progress = { ...last.progress, finished: false, currentSeconds: 75 };
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: [start, { ...last, durationSeconds: null, progress: { ...last.progress, durationSeconds: null } }],
    page: { ...onePage, totalElements: 2 }
  } }));
  const parts = Array.from({ length: 5 }, (_, i) => ({
    ...series, id: i ? titleId.slice(0, -1) + (i + 1) : titleId, partLabel: 'Phần ' + (i + 1),
    franchise: { ...ref, order: i + 1 }, franchiseRole: i ? 'MAIN' : 'SPIN_OFF'
  }));
  await page.route('**/api/v1/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, status: 'PUBLISHED' }, items: parts, page: { ...onePage, totalElements: parts.length }
  } }));
  await page.reload();
  await page.getByRole('link', { name: t.episodes, exact: true }).press('Enter');
  await expect(page.locator('#danh-sach-tap')).toBeFocused();
  await expect(page.locator('#danh-sach-tap ol')).toHaveCSS('grid-template-columns', /^\S+ \S+ \S+$/);
  await expect(page.locator('#danh-sach-tap li').last()).toHaveClass(/border-accent/);
  await expect(page.getByText(/Xem tiếp từ 1:15/)).toBeVisible();
  await expect(page.getByText(/Xem từ đầu/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Xem tập 1' })).toHaveAttribute('href', '/watch/' + episodeId);
  await page.setViewportSize({ width: 390, height: 812 });
  const strip = page.getByRole('list', { name: t.viewing });
  await page.getByRole('button', { name: new RegExp(t.later) }).press('Enter');
  await expect.poll(() => strip.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await strip.getByRole('link').first().focus();
  for (let i = 1; i < parts.length; i++) await page.keyboard.press('Tab');
  await expect(strip.getByRole('link').last()).toBeFocused();
  await expect(strip.getByRole('link').last()).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(() => strip.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await scan(page);
  await page.getByRole('link', { name: /Xem loạt phim/ }).press('Enter');
  await expect(page.getByText(/Spin-off/)).toBeVisible();
  await scan(page);
  await page.route('**/api/v1/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, status: 'PUBLISHED' }, items: [], page: { ...onePage, totalElements: 0, totalPages: 0 }
  } }));
  await page.getByRole('button', { name: t.release, exact: true }).press('Enter');
  await expect(page.getByText(t.empty)).toBeVisible();
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: [], page: { ...onePage, totalElements: 0, totalPages: 0 }
  } }));
  await page.goto('/titles/' + titleId);
  await expect(page.getByText(t.noEpisodes)).toBeVisible();
  await expect(page.locator('main a[href^="/watch/"]')).toHaveCount(0);
});

// The shell fixture deliberately holds the media segment. Supply the full event order
// including advancement after a seek. Chrome smoke covers decoded HLS.
async function simulateNaturalEnd(video: Locator) {
  await video.evaluate(element => {
    const media = element as HTMLVideoElement;
    Object.defineProperties(media, {
      currentTime: { configurable: true, writable: true, value: 4 },
      paused: { configurable: true, value: false }
    });
    media.dispatchEvent(new Event('seeked'));
    media.dispatchEvent(new Event('playing'));
    media.currentTime = 5;
    media.dispatchEvent(new Event('timeupdate'));
    Object.defineProperty(media, 'paused', { configurable: true, value: true });
    media.dispatchEvent(new Event('ended'));
  });
}

async function seriesFixture(page: Page) {
  await signIn(page);
  const items = Array.from({ length: 40 }, (_, index) => ({
    ...episode, ordinal: index + 1, displayLabel: String(index + 1), durationSeconds: 90, videoStatus: 'READY',
    synopsis: index ? null : 'Chuyến đi đầu tiên.',
    id: index ? episodeId.slice(0, -4) + String(index).padStart(4, '0') : episodeId
  }));
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items, page: { ...onePage, totalElements: items.length }
  } }));
  await page.route('**/api/v1/episodes/' + episodeId, route => route.fulfill({ json: {
    episode: items[0], title: { ...title, contentType: 'TV_SEASON', availability: 'PLAYABLE',
      episodeCount: items.length, playableEpisodeCount: items.length }, synopsis: null
  } }));
  await page.route('**/api/v1/episodes/' + episodeId + '/playback', route => route.fulfill({ json: {
    attempt: '1', markerRevision: '0',
    episodeId, titleId, videoAssetId: episodeId, hlsManifestUrl: '/hls/video-assets/' + episodeId + '/master.m3u8',
    vietsubMode: 'HARD', vietsubRevision: '1', subtitles: [],
    activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
    progressGeneration: 0, nextEpisodeUnavailable: false, nextEpisode: { episodeId: items[1].id, displayLabel: '2' }
  } }));
  // Keep the first segment pending as in server.mjs. A terminal HLS error would
  // unmount the controls mid-Tab. The player suite covers network failures.
  await page.route('**/master.m3u8', route => route.fulfill({
    contentType: 'application/vnd.apple.mpegurl',
    body: ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:6,', 'segments/seg_00000.ts', '#EXT-X-ENDLIST', ''].join('\n')
  }));
  await page.route('**/segments/seg_00000.ts', () => { /* Released on page close. */ });
  return items;
}

test('P22 blocked start places the manual play button over the video at 320 px', async ({ page }) => {
  const items = await seriesFixture(page);
  const second = items[1].id;
  await page.route('**/api/v1/episodes/' + second, route => route.fulfill({ json: {
    episode: items[1], title: { ...title, contentType: 'TV_SEASON', availability: 'PLAYABLE',
      episodeCount: items.length, playableEpisodeCount: items.length }, synopsis: null
  } }));
  await page.route('**/api/v1/episodes/' + second + '/playback', route => route.fulfill({ json: {
    attempt: '1', markerRevision: '0',
    episodeId: second, titleId, videoAssetId: second, hlsManifestUrl: '/hls/video-assets/' + second + '/master.m3u8',
    activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
    progressGeneration: 0, nextEpisodeUnavailable: true, nextEpisode: null
  } }));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/watch/' + episodeId);
  const video = page.locator('.vod-frame video');
  await expect(page.locator('.vod-next button')).toBeVisible();
  await video.evaluate(element => {
    (element as HTMLVideoElement).play = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError'));
  });
  await page.locator('.vod-next button').press('Enter');
  await expect(page.locator('.vod-next')).toHaveText(strings.series.blocked);
  await video.dispatchEvent('canplay');
  const play = page.locator('.vod-end').getByRole('button', { name: strings.series.play, exact: true });
  await expect(play).toBeVisible();
  await play.click({ trial: true });
  const buttonBox = (await play.boundingBox())!;
  const videoBox = (await video.boundingBox())!;
  expect(buttonBox.x).toBeGreaterThanOrEqual(videoBox.x);
  expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(videoBox.x + videoBox.width);
  expect(buttonBox.y).toBeGreaterThanOrEqual(videoBox.y);
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(videoBox.y + videoBox.height);
});

test('P22 end card holds, cancels once and respects the device preference', async ({ page }) => {
  const items = await seriesFixture(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/watch/' + episodeId);
  const frame = page.locator('.vod-frame');
  const video = frame.locator('video');
  const card = frame.locator('.vod-end');
  const toggle = frame.getByRole('button', { name: controls.autoNext });
  const now = card.getByRole('button', { name: controls.now });
  const next = card.getByRole('button', { name: strings.series.next, exact: true });
  await expect(page.locator('.vod-next button')).toBeVisible();
  await simulateNaturalEnd(video);
  await expect(now).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await now.focus();
  await page.keyboard.press('Tab');
  await expect(card.getByRole('button', { name: controls.cancel })).toBeFocused();
  await scan(page);
  await page.waitForTimeout(3200);
  await expect(now).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(next).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(page.locator('.vod-next button')).toBeVisible();
  await simulateNaturalEnd(video);
  await expect(next).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.press('Enter');
  await expect(now).toHaveCount(0);
  await video.dispatchEvent('seeking');
  await simulateNaturalEnd(video);
  await expect(now).toBeVisible();
  await now.press('Enter');
  await expect(page).toHaveURL(new RegExp('/watch/' + items[1].id + '$'), { timeout: 8000 });
});

test('M6 keeps poster cards inside the viewport with 200% text', async ({ page }) => {
  await fixtures(page);
  const parts = [titleId, episodeId].map((id, index) => ({
    ...title, id, genres: ['Phiêu lưu'], franchiseRole: 'MAIN',
    franchise: { id: franchiseId, name: franchise.name, order: index + 1 }
  }));
  await page.route('**/api/v1/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, status: 'PUBLISHED' }, items: parts, page: { ...onePage, totalElements: parts.length }
  } }));
  await page.goto('/franchises/' + franchiseId);
  const cards = page.locator('main li a');
  await expect(cards).toHaveCount(2);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const poster = cards.last().locator('div[aria-hidden]').first();
    expect(await poster.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
  }
  await cards.first().focus();
  await page.keyboard.press('Tab');
  await expect(cards.last()).toBeFocused();
});

test('M7 reserves the header, media and episode panel through separate loading phases', async ({ page }) => {
  await seriesFixture(page);
  let restore!: () => void;
  let play!: () => void;
  let list!: () => void;
  const auth = new Promise<void>(resolve => {
    restore = resolve;
  });
  const playback = new Promise<void>(resolve => {
    play = resolve;
  });
  const episodes = new Promise<void>(resolve => {
    list = resolve;
  });
  await page.route('**/api/v1/auth/refresh', async route => {
    await auth;
    await route.fallback();
  });
  await page.route('**/api/v1/episodes/*/playback', async route => {
    await playback;
    await route.fallback();
  });
  await page.route('**/api/v1/titles/*/episodes?*', async route => {
    await episodes;
    await route.fallback();
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/watch/' + episodeId);
  const main = page.locator('main');
  await expect(main.getByRole('status')).toContainText(strings.auth.checking);
  const top = await main.evaluate(node => node.getBoundingClientRect().top);
  restore();
  const frame = main.locator('.vod-frame');
  await expect(frame.getByRole('status')).toContainText(strings.catalog.loadingTitle);
  expect(await main.evaluate(node => node.getBoundingClientRect().top)).toBe(top);
  const stage = await frame.locator('.vod-placeholder').boundingBox();
  play();
  const video = frame.locator('video');
  await expect(video).toBeVisible();
  expect(await video.boundingBox()).toEqual(stage);
  await page.setViewportSize({ width: 1440, height: 900 });
  const info = main.locator('.vod-watch-info');
  await expect(main.getByText(strings.series.loadingEpisodes)).toBeVisible();
  const pending = await info.boundingBox();
  expect(pending!.y).toBeGreaterThanOrEqual(await frame.evaluate(node => node.getBoundingClientRect().bottom));
  list();
  await expect(main.locator('.vod-episodes ol')).toBeVisible();
  expect(await info.boundingBox()).toEqual(pending);
});

test('M05 uses confirmed ranges outside captions and rechecks every explicit seek', async ({ page }) => {
  await seriesFixture(page);
  const path = '/video-assets/' + episodeId + '/subtitles/1/' + titleId;
  const body = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nHẹn gặp ở bến cảng.\n\n';
  const track = { id: titleId, language: 'vi', label: 'Tiếng Việt', default: true, forced: false,
    byteLength: Buffer.byteLength(body), path };
  const chapters = [{ timeMs: 0, label: 'Bến tàu' }, { timeMs: 8125, label: 'Trở về' }];
  let changed = false;
  let reads = 0;
  await page.route('**/api/v1/episodes/*/playback', route => {
    reads++;
    return route.fulfill({ json: {
      attempt: '1', markerRevision: changed ? '2' : '1',
      markers: changed ? { revision: '2', chapters: [] }
        : { revision: '1', opening: { startMs: 1001, endMs: 5001 },
          ending: { startMs: 6001, endMs: 7501 }, chapters },
      episodeId, titleId, videoAssetId: episodeId, hlsManifestUrl: '/hls/video-assets/' + episodeId + '/master.m3u8',
      activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      progressGeneration: 0, nextEpisodeUnavailable: false, nextEpisode: null,
      vietsubMode: 'SIDECAR', vietsubRevision: '1', subtitles: [track]
    } });
  });
  await page.route('**/api/v1' + path, route => route.fulfill({ contentType: 'text/vtt', body }));
  await page.goto('/watch/' + episodeId);
  const frame = page.locator('.vod-frame');
  const video = frame.locator('video');
  const skip = frame.getByRole('button', { name: controls.opening });
  await expect(frame.locator('.vod-subtitles')).toBeVisible();
  await video.evaluate(element => {
    Object.defineProperty(element, 'currentTime', { configurable: true, writable: true, value: 0 });
    element.dispatchEvent(new Event('canplay'));
  });
  const seek = (time: number) => video.evaluate((element, seconds) => {
    (element as HTMLVideoElement).currentTime = seconds;
    element.dispatchEvent(new Event('seeked'));
  }, time);
  const ending = frame.getByRole('button', { name: controls.ending });
  for (const ms of [6000, 6001, 6002, 7500, 7501, 7502]) {
    await seek(ms / 1000);
    await expect(ending).toHaveCount(ms >= 6001 && ms < 7501 ? 1 : 0);
  }
  for (const ms of [1000, 1001, 1002, 5000, 5001, 5002, 2000]) {
    await seek(ms / 1000);
    await expect(skip).toHaveCount(ms >= 1001 && ms < 5001 ? 1 : 0);
  }
  await scan(page);
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => frame.evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const strip = rect('.vod-markers');
      return rect('video').bottom <= strip.top + 1 && rect('.vod-subtitles').bottom <= strip.top + 1
        && (!root.querySelector('.vod-bar') || strip.bottom <= rect('.vod-bar').top + 1)
        && root.scrollWidth <= root.clientWidth + 1;
    })).toBe(true);
  }
  const trigger = frame.getByRole('button', { name: /Chương.*Bến tàu/ });
  await trigger.press('ArrowUp');
  const last = frame.getByRole('menuitemradio', { name: /Trở về/ });
  await expect(last).toBeFocused();
  await last.press('Escape');
  await expect(trigger).toBeFocused();
  const baseline = reads;
  await skip.press('Enter');
  const time = () => video.evaluate(element => (element as HTMLVideoElement).currentTime);
  await expect.poll(time).toBe(5.001);
  await video.dispatchEvent('seeked');
  await expect(frame).toBeFocused();
  await trigger.press('Enter');
  await last.press('Enter');
  await expect.poll(time).toBe(8.125);
  await seek(2);
  changed = true;
  await skip.click();
  await expect(frame.locator('.vod-markers')).toHaveCount(0);
  expect(await time()).toBe(2);
  expect(reads - baseline).toBe(3);
});

test('M7 keeps the status, first cue and controls separate while loading at 200% text', async ({ page }) => {
  await seriesFixture(page);
  const body = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nHẹn gặp ở bến cảng.\nĐường về còn xa lắm!\n\n';
  const path = '/video-assets/' + episodeId + '/subtitles/1/' + titleId;
  const track = { id: titleId, language: 'vi', label: 'Tiếng Việt', default: true, forced: false,
    byteLength: Buffer.byteLength(body), path };
  let start!: () => void;
  const pending = new Promise<void>(resolve => {
    start = resolve;
  });
  await page.route('**/api/v1/episodes/*/playback', async route => {
    await pending;
    await route.fulfill({ json: {
      attempt: '1', markerRevision: '0',
      episodeId, titleId, videoAssetId: episodeId, hlsManifestUrl: '/hls/video-assets/' + episodeId + '/master.m3u8',
      activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      progressGeneration: 0, nextEpisodeUnavailable: true, nextEpisode: null,
      vietsubMode: 'SIDECAR', vietsubRevision: '1', subtitles: [track]
    } });
  });
  await page.route('**/api/v1' + path, route => route.fulfill({ contentType: 'text/vtt', body }));
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/watch/' + episodeId);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  const frame = page.locator('.vod-frame');
  const bar = frame.locator('.vod-bar');
  const loading = frame.locator('.vod-placeholder p');
  await expect(loading).toBeVisible();
  if (process.env.VITE_PLAYER_CONTROLS === 'custom') {
    for (const width of [320, 700]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await loading.evaluate(node => node.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual((await bar.boundingBox())!.y);
    }
    await page.setViewportSize({ width: 320, height: 700 });
    await frame.getByRole('button', { name: controls.full, exact: true }).click();
    const exit = frame.getByRole('button', { name: controls.exitFull });
    await expect(exit).toBeInViewport({ ratio: 1 });
    await expect(bar).toBeInViewport({ ratio: 0.99 });
    await expect(loading).toBeInViewport({ ratio: 1 });
    start();
    await expect(frame.locator('.vod-next')).toBeVisible();
    await expect(frame.locator('.vod-subtitles')).toBeVisible();
    await expect(frame.locator('.vod-loading')).toBeVisible();
    await expect.poll(() => frame.evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const loading = rect('.vod-loading');
      return rect('.vod-next').bottom <= loading.top && loading.bottom <= rect('.vod-subtitles').top;
    })).toBe(true);
    await frame.locator('.vod-subtitles').scrollIntoViewIfNeeded();
    await expect(frame.locator('.vod-subtitles')).toBeInViewport({ ratio: 0.99 });
    await expect(exit).toBeInViewport({ ratio: 1 });
    expect(await frame.evaluate(root => root.scrollTop)).toBe(0);
    await exit.click();
    await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true);
    await page.setViewportSize({ width: 320, height: 420 });
    expect(await bar.locator('.vod-auto').evaluate(button => button.scrollHeight <= button.clientHeight)).toBe(true);
    await page.setViewportSize({ width: 700, height: 900 });
  } else {
    await expect(bar).toHaveCount(0);
    start();
  }
  await expect(frame.locator('.vod-subtitles')).toBeVisible();
  await expect(frame.locator('.vod-loading')).toBeVisible();
  await expect.poll(() => frame.evaluate(root => {
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
    const text = rect('.vod-subtitles');
    const controlsTop = root.querySelector('.vod-bar')?.getBoundingClientRect().top;
    return rect('.vod-loading').bottom <= text.top
      && (controlsTop === undefined || Math.round(text.bottom) <= Math.round(controlsTop));
  })).toBe(true);
});

test('M4 loading stays within 320px at 200% text', async ({ page }) => {
  await fixtures(page);
  await page.route('**/api/v1/titles/' + titleId, () => { /* Pending until page close. */ });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/titles/' + titleId);
  await expect(page.getByText(strings.catalog.loadingTitle)).toBeAttached();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('M4 at 200% text keeps the next control in place on a failed list check', async ({ page }) => {
  await fixtures(page);
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/me/lists?*', async route => {
    await wait;
    await route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } });
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/titles/' + titleId);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  const picker = page.getByRole('button', { name: new RegExp(strings.lists.pick) });
  await expect(picker).toHaveText(strings.lists.checking);
  const more = page.getByRole('button', { name: strings.library.more + ' · ' + title.title });
  const before = await more.boundingBox();
  release();
  await expect(picker).toHaveText(strings.lists.unverified);
  expect(await more.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('M4 keeps adjacent actions still when list membership arrives and empty collections collapse',
  async ({ page }) => {
    await fixtures(page);
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/api/v1/me/lists?*', async route => {
      await wait;
      await route.fulfill({ json: [{ id: franchiseId, name: 'Cuối tuần', itemCount: 1, containsTitle: true }] });
    });
    await page.route('**/api/v1/titles/*/collections?*', async route => {
      await wait;
      await route.fallback();
    });
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto('/titles/' + titleId);
    const picker = page.getByRole('button', { name: new RegExp(strings.lists.pick) });
    await expect(picker).toHaveText(strings.lists.checking);
    const more = page.getByRole('button', { name: strings.library.more + ' · ' + title.title });
    const before = await more.boundingBox();
    const labelStart = () => picker.evaluate(button => {
      const label = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getBoundingClientRect().left;
    });
    const start = await labelStart();
    const chips = page.getByRole('region', { name: editorial.belongsTo });
    await expect(chips).toBeVisible();
    expect((await chips.boundingBox())!.height).toBeLessThan(48);
    await more.focus();
    release();
    await expect(picker).toHaveText(strings.lists.saved(1));
    expect(await labelStart()).toBe(start);
    await expect(chips).toHaveCount(0);
    expect(await more.boundingBox()).toEqual(before);
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
  });

test('M7 panel fits the player with long lists and stacks on narrow screens or in theater', async ({ page }, info) => {
  const items = await seriesFixture(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/watch/' + episodeId);
  const frame = page.locator('.vod-frame');
  const panel = page.locator('.vod-episodes');
  const list = panel.locator('ol');
  await expect(list.getByRole('link')).toHaveCount(items.length);
  await expect(list.getByText('Chuyến đi đầu tiên.')).toBeVisible();
  await expect(list.locator('a[aria-current=page] > span').first()).toHaveCSS('width', '128px');
  await expect.poll(() => list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await expect.poll(() => panel.evaluate(node =>
    node.clientHeight === node.parentElement?.querySelector('.vod-frame')?.clientHeight)).toBe(true);
  const below = () => panel.evaluate(node => node.getBoundingClientRect().top
    >= node.previousElementSibling!.getBoundingClientRect().bottom);
  if (process.env.VITE_PLAYER_CONTROLS === 'custom') {
    await expect(frame).toHaveAccessibleName(title.title + ' · Tập 1');
    const next = page.getByRole('button', { name: /Tập tiếp theo/ });
    await expect(next).toBeVisible();
    await frame.locator('.vod-bar button').last().press('Tab');
    await expect(page.getByRole('heading', { level: 1 }).getByRole('link')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(panel.locator(':focus')).toHaveCount(1);
    const first = list.getByRole('link').first();
    await first.focus();
    await simulateNaturalEnd(frame.locator('video'));
    await expect(frame.locator('.vod-end')).toBeVisible();
    await expect(first).toBeFocused();
    await frame.locator('video').dispatchEvent('seeking');
    await expect(frame.locator('.vod-end')).toHaveCount(0);
    await next.focus();
    await simulateNaturalEnd(frame.locator('video'));
    await expect(frame.getByRole('button', { name: controls.now })).toBeFocused();
    await frame.locator('video').dispatchEvent('seeking');
    await expect(page.locator('.vod-next button')).toBeFocused();
    await page.getByRole('button', { name: controls.theater, exact: true }).focus();
    await page.keyboard.press('f');
    await expect(frame.locator('.vod-next button')).toBeVisible();
    await next.focus();
    await page.evaluate(() => document.exitFullscreen());
    await expect(frame.locator('.vod-next button')).toHaveCount(0);
    await expect(next).toBeFocused();
    // Exercise the prefixed event path without relying on a Safari installation.
    await frame.evaluate(node => {
      Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, value: node });
      document.dispatchEvent(new Event('webkitfullscreenchange'));
    });
    await expect(frame.locator('.vod-next button')).toBeFocused();
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'webkitFullscreenElement');
      document.dispatchEvent(new Event('webkitfullscreenchange'));
    });
    await expect(frame.locator('.vod-next button')).toHaveCount(0);
    await expect(next).toBeFocused();
    await page.getByRole('button', { name: controls.theater, exact: true }).press('Enter');
    await expect.poll(below).toBe(true);
    await page.getByRole('button', { name: controls.theater, exact: true }).press('Enter');
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  const header = page.getByRole('banner');
  await expect(header.getByRole('link', { name: editorial.discover })).toHaveAttribute('href', '/titles');
  await expect(header.getByRole('button', { name: strings.layout.accountMenu })).toHaveText('F');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 390 ? 844 : 720 });
    await expect.poll(below).toBe(width < 1440);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('watch-' + width + '.png') });
  }
});

test('P31 Home separates progress and tracking and opens card actions without shifting the row', async ({ page }) => {
  await fixtures(page);
  const items = Array.from({ length: 8 }, (_, i) => {
    const id = episodeId.slice(0, -1) + i;
    const movie = { ...title, id: titleId.slice(0, -1) + (i + 1), availability: 'PLAYABLE', playableEpisodeCount: 1 };
    const progress = { episodeId: id, currentSeconds: 2, durationSeconds: 30, finished: false };
    return { kind: 'RESUME', title: movie, progress,
      episode: { ...episode, id, titleId: movie.id, videoStatus: 'READY', progress } };
  });
  await page.route('**/api/v1/me/continue-watching', route => route.fulfill({ json: items }));
  await page.goto('/home');
  await expect(page.getByRole('heading', { name: strings.viewer.watching, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: strings.viewer.trackedWatching }))
    .toHaveAttribute('href', '/library?status=WATCHING');
  const row = page.getByRole('listitem').filter({ has: page.locator('a[href="/watch/' + episodeId + '"]') });
  const trigger = row.getByRole('button', { name: strings.library.more + ' · ' + title.title });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const link = row.locator('a').first();
    await link.hover();
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    await trigger.scrollIntoViewIfNeeded();
    const before = await row.boundingBox();
    await trigger.click();
    const panel = row.locator('.library-actions');
    await expect(panel).toBeInViewport({ ratio: 0.99 });
    await panel.getByRole('button', { name: strings.library.hide }).click({ trial: true });
    expect(await row.boundingBox()).toEqual(before);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(panel).toHaveCount(0);
  }
  await page.setViewportSize({ width: 390, height: 820 });
  await trigger.click();
  await expect(row.locator('.library-actions')).toBeVisible();
  await row.evaluate(item => item.parentElement!.scrollTo({ left: item.parentElement!.scrollWidth }));
  await expect(trigger).not.toBeInViewport();
  await expect(row.locator('.library-actions')).toHaveCount(0);
});

test('P31 uses the latest zero-second episode, shows saved lists and keeps overlays above the grid', async ({ page }) => {
  await signIn(page);
  const synopsis = 'Con tàu rời bến lúc bình minh.';
  const rows = [2, 0, 21].map((position, index) => {
    const id = episodeId.slice(0, -1) + index;
    return { ...episode, id, ordinal: index + 1, displayLabel: index ? 'SP1' : '1', durationSeconds: 30,
      synopsis: index === 0 ? synopsis : index === 1 ? null : 'Một chuyến đi. '.repeat(90),
      videoStatus: 'READY', progress: { episodeId: id, finished: false, currentSeconds: position,
        durationSeconds: 30, lastPlayedAt: '2026-01-0' + [2, 3, 1][index] + 'T00:00:00Z' } };
  });
  const series = { ...detail, episode: undefined, title: 'Bến cảng A', contentType: 'TV_SEASON', availability: 'PLAYABLE',
    episodeCount: 3, playableEpisodeCount: 3, libraryStatus: 'WATCHING' };
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: series }));
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: rows, page: { ...onePage, totalElements: rows.length }
  } }));
  const reads: string[] = [];
  await page.route('**/api/v1/episodes/*', route => {
    reads.push(route.request().url());
    return route.abort();
  });
  let saved = true;
  let lookups = 0;
  const lists = strings.lists;
  await page.route('**/api/v1/me/lists**', route => {
    if (route.request().method() === 'DELETE') {
      expect(route.request().url()).toContain('/' + franchiseId + '/items/' + titleId);
      saved = false;
      return route.fulfill({ status: 204 });
    }
    expect(new URL(route.request().url()).search).toBe('?titleId=' + titleId);
    lookups++;
    return route.fulfill({ json: [{ id: franchiseId, name: 'a', itemCount: Number(saved), containsTitle: saved }] });
  });
  await page.goto('/titles/' + titleId);
  const picker = page.getByRole('button', { name: new RegExp(lists.pick) });
  await expect(picker).toHaveText(lists.saved(1));
  await expect(page.getByText(strings.series.zeroAnchor('SP1'))).toBeVisible();
  await expect(page.locator('article header a[href^="/watch/"]')).toHaveAttribute('href', '/watch/' + rows[1].id);
  const summary = page.locator('.vod-episodes summary').first();
  await expect(page.locator('.vod-episodes details')).toHaveCount(2);
  await expect(page.getByText(synopsis)).toBeHidden();
  await summary.press('Enter');
  await expect(page.getByText(synopsis)).toBeVisible();
  await summary.press('Space');
  await expect(page.getByText(synopsis)).toBeHidden();
  await expect(page.locator('.vod-episodes li').nth(1).locator('p')).toHaveCount(0);
  await expect(page.locator('.vod-episodes li').last()).toContainText('Một chuyến đi.');
  expect(reads).toEqual([]);
  await page.reload();
  await expect(picker).toHaveText(lists.saved(1));
  await picker.click();
  await expect(page.getByRole('checkbox')).toBeChecked();
  expect(lookups).toBe(2);
  // The server confirms the removal before the controlled checkbox changes.
  await page.getByRole('checkbox').click();
  await expect(page.getByRole('checkbox')).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(picker).toContainText(strings.series.lists);
  await page.evaluate(() => window.scrollBy(0, 120));
  const actions = page.locator('.library-more > button');
  const bounds = await actions.boundingBox();
  await actions.click();
  expect(await actions.boundingBox()).toEqual(bounds);
  const reset = page.getByRole('button', { name: strings.library.reset });
  await reset.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: strings.common.cancel })).toBeFocused();
  await expect(page.locator('main').locator('xpath=ancestor-or-self::*[@inert]')).toHaveCount(1);
  await page.mouse.click(40, 150);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(reset).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await page.locator('.library-tracking > button').press('ArrowDown');
  await page.keyboard.press('End');
  const last = page.getByRole('menuitemradio').last();
  await expect(last).toBeFocused();
  await last.click({ trial: true });
  await page.keyboard.press('Escape');
  const tracking = page.locator('.library-tracking > button');
  await expect(tracking).toBeFocused();
  await page.setViewportSize({ width: 390, height: 620 });
  await tracking.click();
  await expect(last).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(tracking).not.toBeInViewport();
  await expect(last).toHaveCount(0);
  await expect(tracking).toBeFocused();
});

test('S4 detail uses real counts, private progress and compact controls across widths', async ({ page }) => {
  await signIn(page);
  const t = strings.series;
  const data = { ...detail, episode: undefined, contentType: 'TV_SEASON', availability: 'PLAYABLE',
    episodeCount: 3, playableEpisodeCount: 2, completedPlayableEpisodeCount: 1,
    expectedEpisodeCount: 2 as number | null };
  const rows = [1, 2, 3].map(n => {
    const id = episodeId.slice(0, -1) + n;
    return { ...episode, id, ordinal: n, displayLabel: String(n), videoStatus: n < 3 ? 'READY' : null, synopsis: null,
      durationSeconds: n < 3 ? 90 : null, progress: n === 3 ? null : {
        episodeId: id, finished: n === 1, currentSeconds: n === 1 ? 90 : 36, durationSeconds: 90,
        lastPlayedAt: '2026-01-0' + n + 'T00:00:00Z'
      } };
  });
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: data }));
  await page.route('**/api/v1/titles/*/episodes?*', route => route.fulfill({ json: {
    items: rows, page: { ...onePage, totalElements: rows.length }
  } }));
  await page.goto('/titles/' + titleId);
  const grid = page.locator('.vod-episodes ol');
  await expect(page.getByRole('navigation', { name: t.breadcrumb })
    .getByRole('link', { name: strings.viewer.series })).toHaveAttribute('href', /section=series/);
  await expect(grid.locator('li')).toHaveCount(3);
  await expect(page.getByText(t.counts(3, 2, 2))).toBeVisible();
  const part = page.getByRole('progressbar', { name: t.episodes });
  await expect(part).toHaveJSProperty('value', 1);
  await expect(part).toHaveJSProperty('max', 2);
  await expect(part).toHaveCSS('height', '6px');
  const progress = grid.getByRole('progressbar');
  await expect(progress).toHaveCount(1);
  await expect(progress).toHaveCSS('height', '4px');
  await expect(progress).toHaveJSProperty('value', 36);
  await expect(progress).toHaveCSS('color', await progress.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'rgb(var(--accent))';
    el.parentElement!.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }));
  await expect(grid.locator('details')).toHaveCount(0);
  const admin = page.getByRole('button', { name: strings.catalog.adminSection });
  await expect(admin).toHaveAttribute('aria-expanded', 'false');
  await admin.press('Enter');
  await expect(page.getByRole('link', { name: strings.catalog.editTitle })).toBeVisible();
  await admin.press('Space');
  for (const width of [320, 390, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const actions = page.getByRole('button', { name: new RegExp(strings.library.more) });
    await actions.press('Enter');
    await expect(page.getByRole('button', { name: t.clearPart })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    if (width >= 1280) {
      await expect(grid).toHaveCSS('grid-template-columns', /^\S+ \S+ \S+$/);
      const poster = await page.locator('article > div').first().boundingBox();
      expect(poster!.width).toBeGreaterThanOrEqual(240);
      expect(poster!.width).toBeLessThanOrEqual(280);
    } else {
      const link = grid.locator('a').first();
      const thumb = (await link.locator(':scope > span').first().boundingBox())!;
      const text = (await link.locator('strong').boundingBox())!;
      expect(thumb.x + thumb.width).toBeLessThanOrEqual(text.x);
      // Firefox can return a subpixel float just above 120 for a 120 CSS px track.
      expect(await link.locator(':scope > span').first().evaluate(el => el.clientWidth)).toBeLessThanOrEqual(120);
      expect(Math.abs(thumb.y - text.y)).toBeLessThanOrEqual(2);
    }
  }
  await scan(page);
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(progress).toBeVisible();
  await expect(part).toHaveAccessibleName(t.episodes);
  data.expectedEpisodeCount = null;
  data.completedPlayableEpisodeCount = 0;
  data.playableEpisodeCount = 0;
  data.availability = 'UNAVAILABLE';
  rows.length = 0;
  data.episodeCount = 0;
  await page.reload();
  await expect(page.getByText(t.counts(0, 0, null))).toBeVisible();
  await expect(page.getByText(t.noEpisodes)).toBeVisible();
  await expect(page.getByRole('progressbar')).toHaveCount(0);
});

test('M11 profile mutation, keyboard, reset, axe and narrow layout', async ({ page }, info) => {
  await signIn(page);
  const t = strings.settings;
  await page.evaluate(id => localStorage.setItem('vod.player.preferences.v1', JSON.stringify({
    version: 1, users: {
      [id]: { volume: 0.35, muted: true, theater: true, playbackRate: 8, autoNext: 'bad' },
      other: { autoNext: false, playbackRate: 2 }
    }
  })), titleId);
  const trigger = page.getByRole('button', { name: strings.layout.accountMenu });
  await trigger.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  const name = page.getByRole('textbox', { name: strings.auth.displayName });
  await expect(page.getByText(t.admin, { exact: true })).toBeVisible();
  await expect(page.getByText(t.soon)).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(t.appearance) })).toHaveCount(0);
  await expect(page.getByRole('button', { name: new RegExp(t.appearance) })).toHaveCount(0);
  for (const section of [t.profile, t.player, t.shortcuts]) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: section, exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(name).toBeFocused();
  await expect(page.getByRole('textbox', { name: strings.auth.email })).toHaveAttribute('readonly', '');
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  let attempts = 0;
  await page.route('**/api/v1/users/me', route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual({ displayName: 'Minh An' });
    if (++attempts === 1) return route.fulfill({ status: 503 });
    return route.fulfill({ json: {
      id: titleId, displayName: 'Minh An', email: 'admin@example.test', roles: ['ROLE_ADMIN']
    } });
  });
  await name.fill(' x ');
  await expect(page.getByRole('button', { name: t.save })).toBeDisabled();
  await name.fill(' Minh An ');
  await name.press('Enter');
  await expect(page.getByText(t.failed)).toBeVisible();
  await expect(name).toHaveValue(' Minh An ');
  await expect(trigger).toHaveText('F');
  await expect(page.locator('#profile .account-initial')).toHaveText('F');
  await name.press('Enter');
  await expect(page.getByText(t.saved)).toBeVisible();
  await expect(trigger).toHaveText('M');
  await expect(page.locator('#profile .account-initial')).toHaveText('M');
  await expect(page.getByText('Minh An', { exact: true })).toBeVisible();
  await expect(trigger).toHaveAccessibleName(strings.layout.accountMenu + ' Minh An');
  await expect(name).toHaveValue('Minh An');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
  const reset = page.getByRole('button', { name: t.reset });
  const toggle = page.getByRole('switch');
  await expect(reset).toBeDisabled();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAccessibleDescription(t.delay);
  await expect(page.getByText(t.on, { exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText(t.off, { exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('combobox', { name: t.speed })).toHaveAccessibleDescription(t.speedHelp);
  await expect(page.getByRole('combobox', { name: t.speed })).toHaveValue('1.25');
  await reset.press('Enter');
  await expect(reset).toBeDisabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('combobox', { name: t.speed })).toHaveValue('1');
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem('vod.player.preferences.v1')!).users);
  expect(records[titleId]).toMatchObject({ volume: 0.35, muted: true, theater: true, autoNext: true, playbackRate: 1 });
  expect(records.other).toEqual({ autoNext: false, playbackRate: 2 });
  await expect(page.getByText(t.on, { exact: true })).toBeVisible();
  const sections = page.getByRole('navigation', { name: t.sections });
  const keys = page.locator('.account-keys');
  await expect(keys.locator('kbd')).toHaveCount(t.keys.length);
  await page.locator('#shortcuts').press('Enter');
  await expect(keys).toBeHidden();
  await page.locator('#shortcuts').press('Space');
  await expect(keys).toBeVisible();
  for (const width of [1280, 1024, 1023, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(sections).toHaveCSS('position', width >= 1024 ? 'sticky' : 'static');
    await expect(sections).toHaveCSS('flex-direction', width >= 1024 ? 'column' : 'row');
    for (const [id, label] of [['player', t.player], ['shortcuts', t.shortcuts], ['profile', t.profile]]) {
      await sections.getByRole('link', { name: label }).click();
      await expect(page).toHaveURL(new RegExp('#' + id + '$'));
      const heading = page.getByRole('heading', { name: label, exact: true });
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect.poll(() => heading.evaluate(element => {
        const bottom = document.querySelector('header')!.getBoundingClientRect().bottom;
        return element.getBoundingClientRect().top >= Math.max(0, bottom);
      })).toBe(true);
      if (width >= 1024) await expect(sections).toBeInViewport({ ratio: 1 });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await scan(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('settings-' + width + '.png'), fullPage: true });
  }
});

test('M11 keeps valid preferences independent of the profile draft and usable at 200% text', async ({ page }) => {
  const t = strings.settings;
  await fixtures(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/account#player');
  const speed = page.getByRole('combobox', { name: t.speed });
  await expect(speed).toHaveValue('1');
  await expect(page.getByRole('link', { name: t.player, exact: true })).toHaveAttribute('aria-current', 'location');
  const name = page.getByRole('textbox', { name: strings.auth.displayName });
  const save = page.getByRole('button', { name: t.save });
  await expect(save).toBeDisabled();
  await name.fill('  Fixture Admin  ');
  await expect(save).toBeDisabled();
  await name.fill('Đỗ Thu Hà');
  await expect(save).toBeEnabled();
  await expect(speed.locator('option')).toHaveText(['0,5×', '0,75×', '1×', '1,25×', '1,5×', '1,75×', '2×']);
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    await speed.selectOption(String(rate));
    expect(await page.evaluate(id =>
      JSON.parse(localStorage.getItem('vod.player.preferences.v1')!).users[id].playbackRate, titleId)).toBe(rate);
  }
  await page.getByRole('button', { name: t.reset }).click();
  await expect(name).toHaveValue('Đỗ Thu Hà');
  await expect(page.locator('#profile .account-initial')).toHaveText('F');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    const help = (await page.locator('#speed-help').boundingBox())!;
    const field = (await speed.boundingBox())!;
    expect(help.width).toBeGreaterThan(230);
    expect(field.y).toBeGreaterThanOrEqual(help.y + help.height - 1);
    expect(Math.abs(field.width - help.width)).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await speed.press('Shift+Tab');
  await expect(page.getByRole('switch')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('switch')).not.toBeChecked();
  await expect(page.getByRole('switch')).toHaveCSS('outline-style', 'solid');
  await page.reload();
  await expect(page.getByRole('switch')).not.toBeChecked();
  await expect(speed).toHaveValue('1');
});

test('M11 disables the running countdown from another tab', async ({ page }) => {
  await seriesFixture(page);
  const settings = await page.context().newPage();
  await fixtures(settings);
  await settings.goto('/account');
  await expect(settings.getByRole('switch')).toBeChecked();
  await page.bringToFront();
  await page.goto('/watch/' + episodeId);
  await expect(page.locator('.vod-next button')).toBeVisible();
  await simulateNaturalEnd(page.locator('.vod-frame video'));
  await expect(page.getByRole('button', { name: controls.now })).toBeVisible();
  await settings.getByRole('switch').press('Enter');
  await expect(page.locator('.vod-end').getByRole('button', { name: strings.series.next, exact: true })).toBeVisible();
  await page.bringToFront();
  await page.waitForTimeout(3200);
  await expect(page).toHaveURL(new RegExp('/watch/' + episodeId + '$'));
});

test('M11 serializes saves across visits to Settings', async ({ page }) => {
  await signIn(page);
  await page.goto('/account');
  let release!: () => void;
  const first = new Promise<void>(resolve => {
    release = resolve;
  });
  const names: string[] = [];
  await page.route('**/api/v1/users/me', async route => {
    const { displayName } = route.request().postDataJSON();
    names.push(displayName);
    if (names.length === 1) await first;
    await route.fulfill({ json: { id: titleId, displayName, email: 'admin@example.test', roles: ['ROLE_ADMIN'] } });
  });
  const name = page.getByRole('textbox', { name: strings.auth.displayName });
  await name.fill('First');
  await name.press('Enter');
  await expect.poll(() => names).toEqual(['First']);
  await page.getByRole('link', { name: strings.library.nav }).click();
  await expect(page).toHaveURL(/\/library/);
  const menu = page.getByRole('button', { name: strings.layout.accountMenu });
  await menu.click();
  await page.getByRole('menuitem', { name: strings.common.account }).click();
  await name.fill('Second');
  await name.press('Enter');
  await expect(name).toHaveJSProperty('readOnly', true);
  expect(names).toEqual(['First']);
  release();
  await expect(menu).toHaveText('S');
  await expect(menu).toHaveAccessibleName(strings.layout.accountMenu + ' Second');
  await expect(name).toHaveValue('Second');
  expect(names).toEqual(['First', 'Second']);
});

for (const method of ['getItem', 'setItem'] as const) {
  test('M11 reports tab-only preferences on failed ' + method, async ({ page }) => {
    await signIn(page);
    await page.addInitScript(key => {
      const original = Storage.prototype[key];
      Object.defineProperty(Storage.prototype, key, {
        value(this: Storage, name: string, value: string) {
          if (name === 'vod.player.preferences.v1') throw new Error('Storage blocked');
          return Reflect.apply(original, this, [name, value]);
        }
      });
    }, method);
    await page.goto('/account');
    const toggle = page.getByRole('switch');
    await expect(toggle).toBeChecked();
    if (method === 'getItem') await expect(page.getByText(strings.settings.temporary)).toBeVisible();
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    await expect(page.getByText(strings.settings.temporary)).toBeVisible();
    await expect(page.getByText(strings.settings.device, { exact: true })).toHaveCount(0);
  });
}

test('Discovery shelves preserve targets and keyboard order across navigation', async ({ page }, info) => {
  await fixtures(page);
  const t = strings.discovery;
  const names = ['Gió mùa', 'Qua miền nắng', 'Biển xa', 'Trăng non', 'Đường về', 'Dưới tán cây',
    'Một ngày tháng Tư', 'Giao lộ', 'Nhà bên sông', 'Hoàng hôn', 'Gặp lại', 'Sau cơn mưa'];
  const titles = names.map((name, i) => ({
    ...title, id: titleId.slice(0, -1) + (i + 2).toString(16), title: name, availability: 'PLAYABLE', playableEpisodeCount: 1
  }));
  const items = titles.map(movie => ({ title: movie, reasons: { genres: ['Drama'], people: ['An'] } }));
  await page.route('**/me/recommendations', route => route.fulfill({ json: {
    seed: { titleId, displayTitle: title.title, reason: 'WATCHED' },
    items: items.map((item, i) => i ? { ...item, kind: 'SIMILAR' }
      : { ...item, kind: 'NEXT_PART', reasons: { genres: [], people: [] } })
  } }));
  let failed = false;
  await page.route('**/titles/' + titleId + '/similar', route => {
    if (failed) return route.fulfill({ json: { items } });
    failed = true;
    return route.fulfill({ status: 500, json: {} });
  });
  const first = titles[0];
  await page.route('**/titles/' + first.id, route => route.fulfill({ json: {
    ...detail, id: first.id, title: first.title, episode: { ...episode, titleId: first.id }
  } }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/titles/' + first.id + '/similar', async route => {
    await gate;
    await route.fulfill({ json: { items: [{ ...items[1], title: { ...titles[1], title: 'Stale' } }] } });
  });
  async function capture(name: string) {
    for (const width of [320, 390, 768, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 820 });
      const label = name === 'home' ? t.WATCHED(title.title) : t.similar;
      const left = page.getByRole('button', { name: t.left(label) });
      const right = page.getByRole('button', { name: t.right(label) });
      if (width === 320) {
        await expect(right).toHaveCount(0);
        const list = page.getByRole('region', { name: label }).getByRole('list');
        expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      if (width === 390) {
        await expect(left).toBeDisabled();
        await right.click();
        await expect(left).toBeEnabled();
        await left.press('Enter');
        await expect(left).toBeDisabled();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.evaluate(() => window.scrollTo(0, 0));
      const rail = page.getByRole('region', { name: label });
      const list = rail.getByRole('list');
      if (width === 1440) {
        const count = await list.evaluate(el => Array.from(el.children)
          .filter(child => child.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1).length);
        expect(count).toBe(name === 'home' ? 6 : 4);
        expect((await right.boundingBox())!.y).toBeLessThan((await list.boundingBox())!.y);
        if (name === 'detail') {
          const gap = await rail.evaluate(el => el.getBoundingClientRect().top
            - document.querySelector('article header')!.getBoundingClientRect().bottom);
          expect(gap).toBeLessThanOrEqual(32);
        }
      }
      if (width === 1280) {
        await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${name}-zoom.png`), fullPage: true });
        await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
      }
      if ([320, 390, 1440].includes(width)) await scan(page);
      await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
    }
  }
  await page.goto('/home');
  await expect(page.getByText(t.next, { exact: true })).toBeVisible();
  await capture('home');
  const personal = page.getByRole('region', { name: t.WATCHED(title.title) });
  await expect(personal.getByRole('link').first()).toHaveAttribute('href', '/titles/' + first.id);
  await page.goto('/titles/' + titleId);
  await expect(page.getByText(t.similarFailed)).toBeVisible();
  await expect(page.getByRole('heading', { name: title.title, level: 1 })).toBeVisible();
  await page.getByRole('button', { name: strings.common.retry, exact: true }).press('Enter');
  const links = page.getByRole('region', { name: t.similar }).getByRole('link');
  await expect(links).toHaveCount(12);
  await capture('detail');
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  await links.first().press('End');
  await expect(links.last()).toBeFocused();
  await expect(links.last()).toBeInViewport();
  await page.screenshot({ path: info.outputPath('forced-colors.png') });
  await links.last().press('Home');
  await expect(links.first()).toBeFocused();
  const started = page.waitForRequest('**/titles/' + first.id + '/similar');
  await links.first().locator('[aria-hidden=true]').click();
  await started;
  await expect(page.getByRole('heading', { level: 1, name: first.title })).toBeVisible();
  await expect(links).toHaveCount(0);
  await page.goBack();
  await expect(links).toHaveCount(12);
  release();
  await expect(page.getByText('Stale')).toHaveCount(0);
  await links.nth(1).getByText(titles[1].title, { exact: true }).last().click();
  await expect(page).toHaveURL('/titles/' + titles[1].id);
  await expect(page.getByRole('heading', { name: strings.catalog.titleMissing })).toBeVisible();
  await expect(links).toHaveCount(0);
});

test('Discovery handles a single next part, long explanations and a long series', async ({ page }, info) => {
  const episodes = await seriesFixture(page);
  const name = 'Hành trình qua những vì sao và lời hẹn dưới bầu trời mùa hạ';
  const series = { ...detail, title: name, contentType: 'TV_SEASON', episode: undefined,
    franchise: { id: franchiseId, name, order: 1 }, episodeCount: episodes.length,
    playableEpisodeCount: episodes.length, availability: 'PLAYABLE' };
  const parts = Array.from({ length: 8 }, (_, i) => ({
    ...series, id: titleId.slice(0, -1) + (i + 1), partLabel: 'Phần ' + (i + 1),
    franchise: { ...series.franchise, order: i + 1 }, franchiseRole: 'MAIN'
  }));
  const t = strings.discovery;
  const seed = { titleId: parts[1].id, displayTitle: name, reason: 'RATED' };
  await page.route('**/me/recommendations', route => route.fulfill({ json: {
    seed, items: [{ kind: 'NEXT_PART', title: parts[2], reasons: { genres: [], people: [] } }]
  } }));
  await page.route('**/api/v1/titles/' + titleId, route => route.fulfill({ json: series }));
  await page.route('**/franchises/**', route => route.fulfill({ json: {
    franchise: { ...franchise, name, status: 'PUBLISHED' }, items: parts, page: { ...onePage, totalElements: parts.length }
  } }));
  const genres = ['Khoa học viễn tưởng', 'Phiêu lưu kỳ ảo'];
  const people = ['Nguyễn Hoàng Phương Anh', 'Trần Minh Khánh Dương'];
  const match = { ...title, id: episodeId, title: name + ' • Ngoại truyện', genres, availability: 'PLAYABLE',
    playableEpisodeCount: 1 };
  await page.route('**/titles/' + titleId + '/similar', route => route.fulfill({ json: {
    items: [{ title: match, reasons: { genres, people } }]
  } }));
  await page.setViewportSize({ width: 390, height: 840 });
  await page.goto('/home');
  const row = page.getByRole('region', { name: t.RATED(name) });
  const next = row.getByRole('link', { name: name + ' Phần 3' });
  await expect(next).toHaveAttribute('href', '/titles/' + parts[2].id);
  await expect(next).toHaveAccessibleDescription(`2025 · ${episodes.length} tập ${t.next}`);
  await expect(row.getByRole('button', { name: t.left(t.RATED(name)) })).toHaveCount(0);
  await expect(row.getByRole('button', { name: t.right(t.RATED(name)) })).toHaveCount(0);
  await expect(row.getByRole('button', { name: editorial.preview + ' · ' + name + ' Phần 3' })).toBeVisible();
  await expect(row.getByText(t.next)).toBeVisible();
  await page.screenshot({ path: info.outputPath('next-only.png'), fullPage: true });
  await page.goto('/titles/' + titleId);
  const similar = page.getByRole('region', { name: t.similar });
  await expect(similar.getByText(t.overlap(genres, people))).toBeVisible();
  await expect(page.locator('#phan-heading li')).toHaveCount(8);
  await expect(page.locator('.vod-episodes ol > li')).toHaveCount(40);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 840 });
    await similar.getByRole('link').focus();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const top = await page.locator('header').first().evaluate(el => el.getBoundingClientRect().top);
    if (width === 1440) expect(top).toBe(0);
    await page.screenshot({ path: info.outputPath(`series-scrolled-${width}.png`) });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('header').first()).toBeInViewport();
    if (width === 1440) await page.screenshot({ path: info.outputPath('series-top.png'), fullPage: true });
  }
});

test('Home availability keeps both tabs accessible and links to the selected episode and list', async ({ page }) => {
  await fixtures(page);
  const series = { ...title, contentType: 'TV_SEASON', episodeCount: 6, playableEpisodeCount: 6,
    availability: 'PLAYABLE' };
  const calls: string[] = [];
  await page.route('**/home/availability?*', route => {
    const selected = new URL(route.request().url()).searchParams.get('tab')!;
    calls.push(selected);
    const episodes = ['6.5', '5', '4'].map((displayLabel, i) => ({ episodeId: episodeId.slice(0, -1) + i, displayLabel }));
    return route.fulfill({ json: { items: selected === 'added' ? []
      : [{ title: series, episodes, remainingEpisodeCount: 2 }] } });
  });
  await page.route('**/titles/' + titleId, route => route.fulfill({ json: { ...detail, ...series, episode: null } }));
  await page.route('**/titles/' + titleId + '/episodes*', route => route.fulfill({ json: {
    items: [{ ...episode, videoStatus: 'READY', synopsis: null }], page: onePage
  } }));
  await page.route('**/titles/' + titleId + '/similar', route => route.fulfill({ json: { items: [] } }));
  await page.goto('/home');
  const copy = strings.homeAvailability;
  await expect(page.getByText(copy.added.empty)).toBeVisible();
  expect(calls).toEqual(['added']);
  await page.getByRole('tab', { selected: true }).press('ArrowRight');
  const selected = page.getByRole('tab', { name: copy.episodes.label });
  await expect(selected).toBeFocused();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByText('Tập 6.5')).toHaveAttribute('href', '/watch/' + episodeId);
  await expect(panel.getByRole('link', { name: title.title, exact: true }))
    .toHaveAccessibleDescription('2025 · 6 tập');
  expect(calls).toEqual(['added', 'episodes']);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await scan(page);
  }
  await selected.press('Tab');
  await expect(panel).toBeFocused();
  await panel.getByText('+2 tập').click();
  await expect(page.locator('#danh-sach-tap')).toBeFocused();
  await expect(page).toHaveURL('/titles/' + titleId + '#danh-sach-tap');
});

test('Home tab selection survives blur, forced colors and 200% text with responsive scroll controls',
  async ({ page }) => {
    await fixtures(page);
    const copy = strings.homeAvailability;
    await page.route('**/home/availability?*', route => {
      const added = route.request().url().endsWith('tab=added');
      const items = Array.from({ length: 8 }, (_, i) => ({
        title: { ...title, id: titleId.slice(0, -1) + i, title: 'Phim ' + i, contentType: 'TV_SEASON',
          availability: 'PLAYABLE', playableEpisodeCount: 1 },
        episodes: added ? [] : [{ episodeId: episodeId.slice(0, -1) + i, displayLabel: '6.5' }],
        remainingEpisodeCount: 0
      }));
      return route.fulfill({ json: { items } });
    });
    await page.goto('/home');
    const panel = page.getByRole('tabpanel');
    const selected = page.getByRole('tab', { selected: true });
    const indicator = selected.locator('[aria-hidden=true]');
    for (const tab of [copy.added, copy.episodes]) {
      await expect(selected).toHaveText(tab.label);
      await expect(selected).toHaveAttribute('tabindex', '0');
      await expect(page.getByRole('tab', { selected: false })).toHaveAttribute('tabindex', '-1');
      await page.setViewportSize({ width: 1440, height: 840 });
      await expect(panel.getByRole('listitem')).toHaveCount(8);
      await panel.focus();
      await expect(selected).toHaveCSS('background-color', 'rgb(255, 130, 181)');
      await expect(selected).toHaveCSS('color', 'rgb(48, 18, 34)');
      await expect(indicator).toHaveCSS('border-top-color', 'rgb(255, 130, 181)');
      const right = page.getByRole('button', { name: strings.discovery.right(tab.label) });
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 840 });
        for (const forcedColors of ['none', 'active'] as const) {
          await page.emulateMedia({ forcedColors });
          await expect(indicator).toHaveCSS('border-top-width', '2px');
          await expect(indicator).toHaveCSS('border-top-style', 'solid');
          await expect(panel).toBeFocused();
          for (const size of ['100%', '200%']) {
            await page.evaluate(value => document.documentElement.style.fontSize = value, size);
            await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            const tabs = page.getByRole('tablist');
            if (width === 320) {
              await expect(right).toHaveCount(0);
              const list = panel.getByRole('list');
              expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
              expect((await list.boundingBox())!.y).toBe((await panel.boundingBox())!.y);
            } else {
              await expect(right).toBeVisible();
              const buttons = (await right.boundingBox())!;
              const row = (await tabs.boundingBox())!;
              if (width === 1440) expect(buttons.y).toBeLessThan(row.y + row.height);
              expect(buttons.y >= row.y + row.height || buttons.x >= row.x + row.width).toBe(true);
            }
          }
          await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
        }
        await page.emulateMedia({ forcedColors: 'none' });
      }
      const items = panel.getByRole('listitem');
      await expect(items).toHaveCount(6);
      const expand = panel.getByRole('button', { name: 'Xem tất cả (8)' });
      await expand.press('Enter');
      await expect(items).toHaveCount(8);
      await expect(items.nth(6).getByRole('link').first()).toBeFocused();
      await page.keyboard.press('Tab');
      if (tab === copy.episodes) {
        await expect(items.nth(6).getByRole('link').last()).toBeFocused();
        await page.keyboard.press('Tab');
      }
      await expect(items.last().getByRole('link').first()).toBeFocused();
      await expect(items.last().getByRole('link').first()).toHaveText(/Phim 7/);
      if (tab === copy.episodes) await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(panel.getByRole('button', { name: 'Thu gọn' })).toBeFocused();
      await page.keyboard.press('Space');
      await expect(items).toHaveCount(6);
      await expect(expand).toBeFocused();
      await selected.press('ArrowRight');
      await expect(selected).toBeFocused();
    }
    await expect(selected).toHaveText(copy.added.label);
  });

test('Home keeps episode focus on reconnect and transfers it locally on failure, retry and empty', async ({ page }) => {
  await fixtures(page);
  const copy = strings.homeAvailability;
  let state = 'ready';
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/home/availability?*', async route => {
    if (route.request().url().endsWith('tab=added')) return route.fulfill({ json: { items: [] } });
    if (state === 'pending') await gate;
    if (state === 'error') return route.fulfill({ status: 503, json: {} });
    const item = { title: { ...title, contentType: 'TV_SEASON', availability: 'PLAYABLE', playableEpisodeCount: 1 },
      episodes: [{ episodeId, displayLabel: '6.5' }], remainingEpisodeCount: 0 };
    return route.fulfill({ json: { items: state === 'empty' ? [] : [item] } });
  });
  async function reconnect() {
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
  }
  await page.goto('/home');
  await page.getByRole('tab', { selected: true }).press('End');
  const panel = page.getByRole('tabpanel');
  const link = panel.getByText('Tập 6.5');
  await link.focus();
  state = 'pending';
  await reconnect();
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await expect(link).toBeFocused();
  release();
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  await expect(link).toBeFocused();
  state = 'error';
  await reconnect();
  await expect(panel.getByText(copy.episodes.failed)).toBeVisible();
  await expect(panel).toBeFocused();
  state = 'ready';
  await panel.getByRole('button', { name: strings.common.retry }).press('Enter');
  await expect(link).toBeVisible();
  await expect(panel).toBeFocused();
  await link.focus();
  state = 'empty';
  await reconnect();
  await expect(panel.getByText(copy.episodes.empty)).toBeVisible();
  await expect(panel).toBeFocused();
});

test('P11 private WebP loads in reserved boxes and cannot survive pagehide or missed logout', async ({ page }) => {
  await signIn(page);
  const webp = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 192;
    canvas.height = 288;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#762042';
    context.fillRect(0, 0, 192, 288);
    context.fillStyle = '#ffd683';
    context.fillRect(24, 24, 144, 80);
    return canvas.toDataURL('image/webp').split(',')[1];
  }), 'base64');
  expect(webp.toString('ascii', 8, 12)).toBe('WEBP');
  const path = `/titles/${titleId}/images/poster/${episodeId}/p192`;
  const posterImage = { version: episodeId,
    variants: [{ id: 'p192', width: 192, height: 288, byteLength: webp.length, path }] };
  let count = 0;
  let renewals = 0;
  let resolveRead!: () => void;
  const ready = new Promise<void>(resolve => {
    resolveRead = resolve;
  });
  await page.route('**/api/v1/titles?*', route => route.fulfill({
    json: { ...listing, items: [{ ...title, posterImage }] }
  }));
  await page.route('**/api/v1' + path, async route => {
    count++;
    expect(Boolean(route.request().headers().authorization)).toBeTruthy();
    await ready;
    await route.fulfill({ contentType: 'image/webp', body: webp, headers: { 'Cache-Control': 'no-store' } });
  });
  await page.route('**/api/v1/images/grants', route => {
    renewals++;
    return route.fulfill({ json: [true] });
  });
  await page.goto('/titles');
  const image = page.locator('main img[alt=""]').first();
  await expect.poll(() => count).toBe(1);
  const before = await image.locator('..').boundingBox();
  resolveRead();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(192);
  expect(await image.locator('..').boundingBox()).toEqual(before);
  const url = await image.getAttribute('src');
  expect(url).toMatch(/^blob:/);
  console.log('P11 WebP bytes', webp.length, 'box', before);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(image).not.toHaveAttribute('src');
  expect(await page.evaluate(src => fetch(src!).then(() => false, () => true), url)).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect(image).toHaveAttribute('src', /^blob:/);
  expect(await image.getAttribute('src')).not.toBe(url);
  expect(renewals).toBe(1);
  expect(count).toBe(1);
  await page.evaluate(() => {
    localStorage.setItem('vod.auth.marker.v2', JSON.stringify({
      version: 2, generation: 999, userId: null, logoutPending: true
    }));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
});

test('P11 Home retry keeps the image box stable with a delayed private WebP', async ({ page }) => {
  await signIn(page);
  const { readFile } = await import('node:fs/promises');
  const webp = await readFile('../backend/common/src/test/resources/p11/poster.webp');
  const path = `/titles/${titleId}/images/poster/${episodeId}/p192`;
  const posterImage = { version: episodeId,
    variants: [{ id: 'p192', width: 192, height: 288, byteLength: webp.length, path }] };
  await page.addInitScript(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput: boolean; value: number })[]) {
        if (!entry.hadRecentInput) document.documentElement.dataset.shifts =
          String(Number(document.documentElement.dataset.shifts ?? 0) + entry.value);
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  let failed = true;
  await page.route('**/api/v1/me/continue-watching', route => {
    if (failed) return route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } });
    const progress = { episodeId, currentSeconds: 58, durationSeconds: 200, finished: false };
    return route.fulfill({ json: [{ kind: 'RESUME',
      title: { ...title, availability: 'PLAYABLE', playableEpisodeCount: 1, posterImage },
      episode: { ...episode, videoStatus: 'READY', progress }, progress }] });
  });
  let send!: () => void;
  const gate = new Promise<void>(resolve => {
    send = resolve;
  });
  await page.route('**/api/v1' + path, async route => {
    await gate;
    await route.fulfill({ contentType: 'image/webp', body: webp, headers: { 'Cache-Control': 'no-store' } });
  });
  await page.goto('/home');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(homeBrowse(page)).toBeVisible();
  failed = false;
  await page.getByRole('button', { name: strings.common.retry }).click();
  const resume = page.locator('main a[href^="/watch/"]');
  await expect(resume).toHaveAttribute('href', '/watch/' + episodeId);
  const image = resume.locator('img');
  const shifts = () => page.evaluate(() => Number(document.documentElement.dataset.shifts ?? 0));
  await page.waitForTimeout(650);
  const box = await image.locator('..').boundingBox();
  const before = await shifts();
  send();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(192);
  await page.waitForTimeout(250);
  const after = await shifts();
  console.log('P11 home before/after WebP', before, after);
  expect(after - before).toBe(0);
  expect(await image.locator('..').boundingBox()).toEqual(box);
  const tile = await resume.locator('.resume-background').boundingBox();
  if (!tile || !box) throw new Error('Missing resume tile or poster');
  expect(tile.width / tile.height).toBeCloseTo(16 / 9, 2);
  expect(box.width / box.height).toBeCloseTo(2 / 3, 2);
  expect(box.height).toBeLessThanOrEqual(tile.height);
  expect(box.y).toBe(tile.y);
  expect(box.x + box.width / 2).toBeCloseTo(tile.x + tile.width / 2, 1);
  await page.route('**/api/v1/auth/logout', route => route.fulfill({ status: 204 }));
  await page.getByRole('button', { name: strings.layout.accountMenu }).click();
  await page.getByRole('menuitem', { name: strings.auth.signOut }).click();
  await expect(page.locator('img[src^="blob:"]')).toHaveCount(0);
});

test('artwork preview, keyboard upload and lost response recovery never replay a body', async ({ page }) => {
  await signIn(page);
  const copy = strings.titleArtwork;
  let posts = 0;
  let key = '';
  const path = `/admin/titles/${titleId}/images/poster`;
  await page.route('**/api/v1/admin/titles/*/images/**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      posts++;
      key = request.headers()['idempotency-key'];
      expect(key).toMatch(/^[a-f0-9-]{36}$/);
      expect(request.headers()['content-type']).toContain('multipart/form-data');
      return route.abort();
    }
    const statusPath = path + '/jobs/by-request/' + key;
    expect(new URL(request.url()).pathname).toBe('/api/v1' + statusPath);
    return route.fulfill({ json: { statusPath, jobId: episodeId, status: 'SUCCEEDED', failureCode: null } });
  });
  await page.goto(`/admin/titles/${titleId}/edit`);
  const other = await page.context().newPage();
  await signIn(other);
  await other.goto(`/admin/titles/${titleId}/edit`);
  const losing = other.getByRole('group', { name: copy.poster, exact: true });
  await expect(losing).toBeVisible();
  let adopted = false;
  await other.route('**/api/v1/admin/titles/*/images/poster/jobs/by-request/*', route => {
    expect(route.request().url()).toContain('/jobs/by-request/' + key);
    adopted = true;
    return route.fulfill({ json: {
      statusPath: path + '/jobs/by-request/' + key, jobId: episodeId, status: 'QUEUED', failureCode: null
    } });
  });
  await other.route('**/api/v1/admin/titles/*/images/poster', route => route.fulfill({
    status: 409, json: { code: 'IMAGE_UPLOAD_CONFLICT' }
  }));
  const poster = page.getByRole('group', { name: copy.poster, exact: true });
  const input = poster.locator('input');
  await input.setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('fake') });
  await expect(poster.getByText(copy.invalid)).toBeVisible();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    canvas.getContext('2d')!.fillRect(0, 0, 320, 480);
    return canvas.toDataURL().split(',')[1];
  });
  await input.setInputFiles({ name: 'poster.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  const preview = poster.getByAltText(copy.preview);
  await expect(preview).toBeVisible();
  await expect(preview).toHaveCSS('object-fit', 'cover');
  expect(await preview.evaluate(node => node.getAttribute('src')?.startsWith(`blob:${location.origin}/`))).toBe(true);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const box = await preview.boundingBox();
    expect(Math.abs(box!.width * 1.5 - box!.height)).toBeLessThan(1);
    expect(await poster.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  expect(posts).toBe(0);
  await input.focus();
  await page.keyboard.press('Tab');
  await expect(poster.getByRole('button', { name: copy.send })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(poster.getByText(copy.uncertain)).toBeVisible();
  // A separate tab may observe a missing key before the first transaction binds it.
  await other.route('**/jobs/by-request/' + key, route => route.fulfill({
    status: 404, json: { code: 'IMAGE_JOB_NOT_FOUND' }
  }), { times: 1 });
  await other.reload();
  await expect(losing.getByText(copy.missing)).toBeVisible();
  await losing.locator('input').setInputFiles({
    name: 'other.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64')
  });
  await other.route('**/api/v1/admin/titles/*/images/poster', route => route.fulfill({
    status: 503, json: {
      status: 503, timestamp: '2026-01-01T00:00:00Z', code: 'UPLOAD_CAPACITY_UNAVAILABLE', message: 'Refused'
    }
  }), { times: 1 });
  await losing.getByRole('button', { name: copy.send }).click();
  await expect(losing.getByText(copy.refused)).toBeVisible();
  expect(adopted).toBe(false);
  await losing.getByRole('button', { name: copy.retry }).click();
  await expect(losing.getByText(copy.QUEUED)).toBeVisible();
  expect(adopted).toBe(true);
  await other.close();
  const absent = '00000000-0000-4000-8000-000000000013';
  const prefix = `title-image:${titleId}:${titleId}:poster:`;
  await page.evaluate(({ prefix, absent, key }) => {
    localStorage.removeItem(prefix + key);
    localStorage.setItem(prefix + absent, absent);
    localStorage.setItem(prefix + key, key);
  }, { prefix, absent, key });
  await page.route('**/jobs/by-request/' + absent, route => route.fulfill({
    status: 404, json: { code: 'IMAGE_JOB_NOT_FOUND' }
  }));
  await page.reload();
  await expect.poll(() => page.evaluate(name => localStorage.getItem(name), prefix + key)).toBeNull();
  await expect(poster.getByText(copy.SUCCEEDED).or(poster.getByText(copy.missing))).toBeVisible();
  expect(posts).toBe(1);
});


test('9C Studio recovers a draft after F5, compares two edits and never replays a rejected PUT', async ({ page }) => {
  await fixtures(page);
  let version = '5';
  const attempts: string[] = [];
  await page.route('**/api/v1/admin/titles/' + titleId, route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: {
      ...detail, genres: adminGenres, version, title: version === '5' ? title.title : 'Bản mới ' + version
    } });
    const data = request.postDataJSON();
    expect(data.genreIds).toEqual([episodeId]);
    expect(data).not.toHaveProperty('genres');
    attempts.push(data.expectedVersion);
    version = String(BigInt(version) + 1n);
    return route.fulfill({ status: 409, json: {
      status: 409, code: 'CATALOG_VERSION_CONFLICT', message: 'Conflict', timestamp: '2027-01-01T00:00:00Z'
    } });
  });
  await page.goto('/admin/titles/' + titleId + '/edit');
  const name = page.locator('#movie-title');
  const genre = page.locator('#movie-genres');
  await genre.fill('Kỳ');
  await genre.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(genre).toHaveValue('Kỳ');
  await genre.clear();
  await name.fill('Nháp của mình');
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: r.resume }).press('Enter');
  await expect(name).toHaveValue('Nháp của mình');
  const save = page.getByRole('button', { name: strings.common.saveChanges });
  await save.press('Enter');
  await expect(page.getByText('Bản mới 6', { exact: true })).toBeVisible();
  const mine = page.getByRole('radio', { name: strings.catalog.title + ' · ' + r.mine });
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    await assertReflow(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await page.emulateMedia({ forcedColors: 'active' });
  await assertReflow(page);
  await mine.press('Space');
  await expect(mine).toBeChecked();
  await page.getByRole('button', { name: r.apply }).press('Enter');
  await expect(name).toBeFocused();
  expect(attempts).toEqual(['5']);
  await save.press('Enter');
  await expect(page.getByText('Bản mới 7', { exact: true })).toBeVisible();
  expect(attempts).toEqual(['5', '6']);
});

test('9C Studio resumes a reordered draft only against its original membership and version', async ({ page }) => {
  await fixtures(page);
  const path = '/admin/franchises/' + franchiseId;
  const items = ['A', 'B'].map((label, index) => ({
    ...title, id: batchId(index), title: label, franchiseRole: 'MAIN'
  }));
  const base = { orderVersion: '8', items: items.map(item => ({ id: item.id, label: item.title })) };
  const ids = [items[1].id, items[0].id];
  let orderVersion = '8';
  const writes: unknown[] = [];
  await page.route('**/api/v1' + path + '**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: { franchise, orderVersion, items, page: { ...onePage, totalElements: 2 } } });
  });
  await page.route('**/api/v1/admin/editor-drafts?*', route => route.fulfill({ json: {
    version: '3', savedAt: '2027-01-01T00:00:00Z', payload: { base, ids }
  } }));
  await page.goto(path);
  const resume = page.getByRole('button', { name: r.resume });
  await resume.click();
  await expect(page.getByRole('button', { name: /^Xuống · B, vị trí 1$/ })).toBeEnabled();
  await expect(page.getByRole('button', { name: strings.admin.save, exact: true })).toBeEnabled();
  expect(writes).toEqual([]);
  await page.reload();
  await expect(resume).toBeVisible();
  orderVersion = '9';
  await resume.click();
  await expect(page.getByRole('button', { name: r.resetOrder })).toBeVisible();
  expect(writes).toEqual([]);
});

test('9C Studio reconciles bulk creation on reload before the 201 response', async ({ page }) => {
  await fixtures(page);
  const text = strings.bulk;
  const path = '/admin/titles/' + titleId;
  let posts = 0;
  const items = [adminEpisode];
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1' + path + '**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/bulk')) {
      posts++;
      items.push({ ...adminEpisode, id: batchId(2), ordinal: 2, displayLabel: '2', status: 'DRAFT' });
      await wait;
      return route.abort();
    }
    if (pathname.endsWith('/episodes')) return route.fulfill({ json: {
      orderVersion: posts ? '9' : '8', items, page: { ...onePage, totalElements: items.length }
    } });
    return route.fulfill({ json: { ...detail, genres: adminGenres, episode: undefined, contentType: 'TV_SEASON' } });
  });
  await page.goto(path + '/episodes');
  const open = page.getByRole('button', { name: text.open });
  await open.click();
  await page.getByLabel(text.to, { exact: true }).fill('2');
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  const create = page.getByRole('button', { name: text.create(1) + '…' });
  await create.click();
  await page.getByRole('dialog').getByRole('button', { name: text.create(1) }).click();
  await expect.poll(() => posts).toBe(1);
  try {
    await page.reload();
  } finally {
    release();
  }
  await open.click();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(page.getByText(text.unknown)).toBeVisible();
  await expect(create).toBeDisabled();
  await page.getByRole('button', { name: text.refresh }).click();
  await expect(page.getByRole('button', { name: r.confirm })).toBeVisible();
  expect(posts).toBe(1);
});

for (const committed of [false, true]) {
  test('9C Studio preserves the immediate order intent across a lost 204, committed=' + committed, async ({ page }) => {
    await fixtures(page);
    const path = '/admin/franchises/' + franchiseId;
    const items = ['A', 'B'].map((label, index) => ({
      ...title, id: batchId(index), title: label, franchiseRole: 'MAIN'
    }));
    let writes = 0;
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/api/v1' + path + '**', async route => {
      if (route.request().method() === 'PUT') {
        writes++;
        expect(route.request().postDataJSON()).toEqual({ expectedVersion: '8', ids: [items[1].id, items[0].id] });
        await wait;
        return route.abort();
      }
      const changed = committed && writes > 0;
      const members = (changed ? [...items].reverse() : items).map((item, i) => ({
        ...item, franchise: { id: franchiseId, name: franchise.name, order: i + 1 }
      }));
      return route.fulfill({ json: { franchise, orderVersion: changed ? '9' : '8',
        items: members, page: { ...onePage, totalElements: 2 } } });
    });
    await page.goto(path);
    await page.getByRole('button', { name: /^Xuống · A · night-train,/ }).click();
    await expect.poll(() => writes).toBe(1);
    try {
      await page.reload();
    } finally {
      release();
    }
    await page.getByRole('button', { name: r.resume }).click({ timeout: 5000 });
    await expect(page.getByRole('heading', { name: r.unknown })).toBeVisible();
    const mine = page.locator('div').filter({ hasText: new RegExp('^' + r.mine) }).getByRole('listitem');
    await expect(mine.first()).toContainText(items[1].id);
    await expect(mine.last()).toContainText(items[0].id);
    await expect(mine.first()).toContainText(r.savedPosition(2, 'B'));
    await expect(page.getByText(workspace.positionChanged)).toHaveCount(0);
    await expect(page.getByRole('button', { name: r.resetOrder })).toBeDisabled();
    expect(writes).toBe(1);
  });
}

test('9C Studio reconciles a pending genre independently of the title on F5', async ({ page }) => {
  await fixtures(page);
  const name = 'Thể loại mới';
  let posts = 0;
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/v1/admin/genres', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: adminGenres });
    posts++;
    await wait;
    return route.abort();
  });
  await page.goto('/admin/titles/' + titleId + '/edit');
  const genre = page.locator('#movie-genres');
  await genre.fill(name);
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  const create = page.getByRole('button', { name: r.create, exact: true });
  await create.click();
  await expect.poll(() => posts).toBe(1);
  try {
    await page.reload();
  } finally {
    release();
  }
  await page.getByRole('button', { name: r.resume }).click();
  await expect(genre).toHaveValue(name);
  await expect(create).toBeDisabled();
  await expect(page.getByRole('heading', { name: r.unknown })).toHaveCount(0);
  await page.getByRole('button', { name: r.checkGenre }).click();
  await page.getByRole('button', { name: r.reselect }).click();
  await expect(genre).toBeEnabled();
  expect(posts).toBe(1);
});

test('9C Studio keeps an explicit MAIN choice after a concurrent description edit', async ({ page }) => {
  await fixtures(page);
  const writes: { expectedVersion: string; franchiseRole?: string }[] = [];
  await page.route('**/api/v1/admin/titles/' + titleId, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {
      ...detail, genres: adminGenres, version: writes.length ? '6' : '5',
      description: writes.length ? 'Bản mô tả vừa cập nhật' : detail.description,
      franchise: { id: franchiseId, name: franchise.name, order: 1, orderVersion: '8' }, franchiseRole: 'MAIN'
    } });
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: {
      status: 409, code: 'CATALOG_VERSION_CONFLICT', message: 'Conflict', timestamp: '2027-01-01T00:00:00Z'
    } });
  });
  await page.goto('/admin/titles/' + titleId + '/edit');
  const role = page.locator('#movie-franchiseRole');
  await role.selectOption('SPECIAL');
  await role.selectOption('MAIN');
  const save = page.getByRole('button', { name: strings.common.saveChanges });
  await save.click();
  const choose = (field: string, which: string) => page.getByRole('radio', { name: field + ' · ' + which });
  await choose(strings.catalog.description, r.latest).check();
  const mine = choose(strings.admin.franchises, r.mine);
  await expect(mine).toBeVisible();
  await mine.check();
  await page.getByRole('button', { name: r.apply }).click();
  expect(writes).toHaveLength(1);
  await save.click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ expectedVersion: '6', franchiseRole: 'MAIN', description: 'Bản mô tả vừa cập nhật' });
});

test('9C Studio defers a competing order draft until the open episode editor closes', async ({ page }) => {
  await fixtures(page);
  let remote = false;
  let checked = false;
  await page.route('**/api/v1/admin/editor-drafts?*', async route => {
    const path = new URL(route.request().url());
    if (path.searchParams.get('slot') !== 'order/episodes/' + titleId || !remote) return route.fallback();
    checked = true;
    return route.fulfill({ json: { version: '1', savedAt: '2027-01-01T00:00:00Z', payload: {
      base: { items: [{ id: episodeId, label: 'Tập 1' }], orderVersion: '8' }, ids: [episodeId], review: 'unknown'
    } } });
  });
  await page.goto('/admin/titles/' + titleId + '/episodes');
  await page.getByRole('button', { name: strings.admin.edit, exact: true }).click();
  const name = page.locator('#episode-name');
  await name.fill('Đang sửa cùng lúc');
  remote = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => checked).toBe(true);
  await expect(name).toHaveValue('Đang sửa cùng lúc');
  await expect(page.getByText(r.draftConflict)).toHaveCount(0);
  await expect(page.getByRole('button', { name: r.chooseRemote })).toHaveCount(0);
  await page.getByRole('button', { name: strings.common.cancel, exact: true }).click();
  await expect(page.getByText(r.draftConflict)).toBeVisible();
  await expect(page.getByRole('button', { name: r.chooseRemote })).toBeVisible();
});

for (const interrupt of ['focus', 'reload', 'lost']) {
  test('9C Studio preserves the pending person intent across ' + interrupt, async ({ page }) => {
    await fixtures(page);
    const person = { id: batchId(18), name: 'Người trùng tên', slug: 'nguoi-trung-ten' };
    const saved: unknown[] = [];
    await page.route('**/api/v1/admin/titles/' + titleId, route => {
      if (route.request().method() === 'GET') return route.fallback();
      saved.push(route.request().postDataJSON().people);
      return route.fulfill({ status: 409, json: {
        status: 409, code: 'CATALOG_VERSION_CONFLICT', message: 'Conflict', timestamp: '2027-01-01T00:00:00Z'
      } });
    });
    let posts = 0;
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/api/v1/admin/people**', async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: {
        items: posts ? [person, { ...person, id: batchId(19), slug: person.slug + '-2' }] : [],
        page: { page: 0, size: 20, totalElements: posts ? 2 : 0, totalPages: posts ? 1 : 0 }
      } });
      posts++;
      await wait;
      if (interrupt === 'lost') return route.abort();
      return route.fulfill({ status: 201, json: person });
    });
    await page.goto('/admin/titles/' + titleId + '/edit');
    await page.getByRole('button', { name: strings.credits.add }).click();
    const input = page.locator('#movie-people-0-personId');
    await input.fill(person.name);
    const create = page.getByRole('button', { name: strings.credits.create(person.name) });
    await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
    await create.click();
    await expect.poll(() => posts).toBe(1);
    try {
      if (interrupt === 'focus') {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(input).toBeVisible();
      }
      if (interrupt === 'reload') await page.reload();
    } finally {
      release();
    }
    if (interrupt === 'reload') await page.getByRole('button', { name: r.resume }).click();
    if (interrupt !== 'focus') {
      await expect(page.getByText(r.personUnknown)).toBeVisible();
      await expect(create).toHaveCount(0);
      await page.getByRole('button', { name: r.checkPeople }).click();
      const match = page.getByRole('button').filter({ hasText: person.id });
      await expect(match).toBeVisible();
      await expect(page.getByRole('button').filter({ hasText: batchId(19) })).toBeVisible();
      await match.click();
    }
    await expect(input).toHaveValue(person.name);
    await expect(create).toHaveCount(0);
    await page.getByRole('button', { name: strings.common.saveChanges }).click();
    await expect.poll(() => saved).toEqual([[{ personId: person.id, role: 'ACTOR' }]]);
    expect(posts).toBe(1);
  });
}

test('9C Studio refreshes a renamed credit by ID on resume and comparison', async ({ page }) => {
  await fixtures(page);
  const person = { id: batchId(18), name: 'Tên lúc chọn', slug: 'ten-luc-chon' };
  const other = { ...person, id: batchId(19), slug: 'ten-luc-chon-2' };
  const saved: unknown[] = [];
  await page.route('**/api/v1/admin/titles/' + titleId, route => {
    if (route.request().method() === 'GET') return route.fallback();
    saved.push(route.request().postDataJSON().people);
    person.name = 'Tên lúc so sánh';
    return route.fulfill({ status: 409, json: {
      status: 409, code: 'CATALOG_VERSION_CONFLICT', message: 'Conflict', timestamp: '2027-01-01T00:00:00Z'
    } });
  });
  let missing = true;
  await page.route('**/api/v1/admin/people**', route => {
    const params = new URL(route.request().url()).searchParams;
    const size = Number(params.get('size'));
    const index = Number(params.get('page'));
    const first = [other, ...Array.from({ length: size - 1 }, (_, i) => ({
      id: batchId(100 + i), name: 'An ' + i, slug: 'an-' + i
    }))];
    const all = params.has('q') ? [other, person] : missing ? first : [...first, person];
    return route.fulfill({ json: {
      items: all.slice(index * size, (index + 1) * size),
      page: { page: index, size, totalElements: all.length, totalPages: Math.ceil(all.length / size) }
    } });
  });
  await page.goto('/admin/titles/' + titleId + '/edit');
  await page.getByRole('button', { name: strings.credits.add }).click();
  const input = page.locator('#movie-people-0-personId');
  await input.fill(person.name);
  await page.getByRole('option').filter({ hasText: person.id }).click();
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  person.name = 'Tên khi mở lại';
  await page.reload();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(page.getByRole('heading', { name: r.loadFailed })).toBeVisible();
  await expect(page.getByRole('button', { name: strings.common.saveChanges })).toHaveCount(0);
  expect(saved).toHaveLength(0);
  missing = false;
  await page.getByRole('button', { name: strings.common.retry, exact: true }).click();
  await expect(input).toHaveValue(person.name);
  await page.getByRole('button', { name: strings.common.saveChanges }).click();
  await expect.poll(() => saved).toEqual([[{ personId: person.id, role: 'ACTOR' }]]);
  await expect(page.getByText(person.name + ' · ACTOR · ' + person.id)).toBeVisible();
  await page.getByRole('radio', { name: strings.catalog.formCredits + ' · ' + r.mine }).check();
  await page.getByRole('button', { name: r.apply }).click();
  await expect(input).toHaveValue(person.name);
});

test('9C Studio sign-out retains only the acknowledged draft for the same account', async ({ page }) => {
  await signIn(page);
  const edit = '/admin/titles/' + titleId + '/edit';
  const name = page.locator('#movie-title');
  const saved = 'Bản đã đồng bộ';
  const unsynced = 'Phần chưa lên máy chủ';
  let deletes = 0;
  await page.route('**/api/v1/auth/logout', route => route.fulfill({ status: 204 }));
  await page.route('**/api/v1/admin/editor-drafts?*', route => {
    const request = route.request();
    if (request.method() === 'DELETE') deletes++;
    if (request.method() === 'PUT' && request.postDataJSON().payload.values.title === unsynced) {
      return route.fulfill({ status: 413, json: {
        status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Limit', timestamp: '2027-01-01T00:00:00Z'
      } });
    }
    return route.fallback();
  });
  await page.goto(edit);
  await name.fill(saved);
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  await name.fill(unsynced);
  await expect(page.getByText(r.draftLimit)).toBeVisible();
  await page.getByRole('button', { name: strings.layout.accountMenu }).click();
  await page.getByRole('menuitem', { name: strings.auth.signOut }).click();
  const dialog = page.getByRole('dialog', { name: r.signOutPrompt });
  await expect(dialog).toHaveAccessibleDescription(r.signOutHelp);
  await expect(dialog.getByRole('button', { name: strings.catalog.discard })).toHaveCount(0);
  await dialog.getByRole('button', { name: strings.auth.signOut }).click();
  await expect(page.getByRole('heading', { name: strings.auth.signIn })).toBeVisible();
  await page.getByLabel(strings.auth.email).fill('admin@example.test');
  await page.getByLabel(strings.auth.password).fill('Fixture-password!');
  await page.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
  await expect(page.getByRole('button', { name: strings.layout.accountMenu })).toBeVisible();
  await page.goto(edit);
  await page.getByRole('button', { name: r.resume }).click();
  await expect(name).toHaveValue(saved);
  expect(deletes).toBe(0);
});

test('9C Studio verifies the destination order before resuming a transfer', async ({ page }) => {
  await fixtures(page);
  const source = batchId(70);
  let version = '8';
  const writes: unknown[] = [];
  await page.route('**/api/v1/admin/titles/' + titleId, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {
      ...detail, genres: adminGenres, franchiseRole: 'MAIN',
      franchise: { id: source, name: 'Loạt cũ', order: 1, orderVersion: '7' }
    } });
    writes.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.route('**/api/v1/admin/franchises/' + franchiseId + '**', route => route.fulfill({ json: {
    franchise, orderVersion: version, items: [], page: { ...onePage, totalElements: 0, totalPages: 0 }
  } }));
  await page.goto('/admin/titles/' + titleId + '/edit');
  const picker = page.locator('#movie-franchiseId');
  await picker.focus();
  await picker.selectOption(franchiseId);
  const order = page.locator('#movie-franchiseOrder');
  await order.fill('3');
  const name = page.locator('#movie-title');
  await name.fill('Chuyển loạt');
  await expect(page.getByText(r.saved('2027-01-01T00:00:00Z'))).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(order).toBeEnabled();
  await expect(order).toHaveValue('3');
  await expect(picker).toHaveValue(franchiseId);
  await expect(name).toHaveValue('Chuyển loạt');
  await expect(page.getByText(r.compare)).toHaveCount(0);
  version = '9';
  await page.reload();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(page.getByText(r.compare)).toBeVisible();
  await expect(order).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test('9C Studio resumes a reconciled episode against its own version after F5', async ({ page }) => {
  await fixtures(page);
  const item = { ...adminEpisode };
  const writes: string[] = [];
  let orderVersion = '8';
  await page.route('**/api/v1/admin/titles/' + titleId + '/episodes?*', route => route.fulfill({
    json: { orderVersion, items: [item], page: onePage }
  }));
  await page.route('**/api/v1/admin/episodes/' + episodeId, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: item });
    writes.push(route.request().postDataJSON().expectedVersion);
    item.version = '10';
    item.name = 'Người khác đổi tên';
    return route.fulfill({ status: 409, json: {
      status: 409, code: 'CATALOG_VERSION_CONFLICT', message: 'Conflict', timestamp: '2027-01-01T00:00:00Z'
    } });
  });
  await page.goto('/admin/titles/' + titleId + '/episodes');
  const edit = page.getByRole('button', { name: strings.admin.edit, exact: true });
  await edit.click();
  const name = page.locator('#episode-name');
  await name.fill('Tên tập cần giữ');
  await page.getByRole('button', { name: strings.admin.save, exact: true }).click();
  await page.getByRole('radio', { name: strings.admin.name + ' · ' + r.mine }).check();
  const saved = page.waitForResponse(response => {
    const request = response.request();
    if (!response.url().includes('/editor-drafts?') || request.method() !== 'PUT') return false;
    const { payload } = request.postDataJSON();
    return payload.version === '10' && !payload.review && payload.values.name === 'Tên tập cần giữ';
  });
  await page.getByRole('button', { name: r.apply }).click();
  await saved;
  orderVersion = '11';
  await page.reload();
  await edit.click();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('Tên tập cần giữ');
  await expect(page.getByText(r.compare)).toHaveCount(0);
  item.version = '11';
  item.name = 'Đổi lần nữa';
  await page.reload();
  await edit.click();
  await page.getByRole('button', { name: r.resume }).click();
  await expect(page.getByText(r.compare)).toBeVisible();
  await expect(name).toBeDisabled();
  expect(writes).toEqual(['9']);
});

test('9C Studio checks a previously opened episode list again on resume and keeps a failed read retryable',
  async ({ page }) => {
    await fixtures(page);
    const latest = { ...adminEpisode };
    const mine = 'Tên đã lưu nháp';
    let reads = 0;
    const writes: string[] = [];
    await page.route('**/api/v1/admin/titles/' + titleId + '/episodes?*', route => route.fulfill({
      json: { orderVersion: '8', items: [latest], page: onePage }
    }));
    await page.route('**/api/v1/admin/episodes/' + episodeId, route => {
      if (route.request().method() !== 'GET') writes.push(route.request().method());
      if (++reads === 1) return route.abort();
      return route.fulfill({ json: latest });
    });
    await page.route('**/api/v1/admin/editor-drafts?*', route => {
      const request = route.request();
      if (!new URL(request.url()).searchParams.get('slot')?.startsWith('episode/')) return route.fallback();
      const base = { name: adminEpisode.name, displayLabel: '1', synopsis: '', slug: '', description: '',
        status: 'PUBLISHED' };
      const saved = { base, values: { ...base, name: mine }, version: '9', slugEdited: true };
      return route.fulfill({ json: { version: '4', savedAt: '2027-01-01T00:00:00Z',
        payload: request.method() === 'GET' ? saved : request.postDataJSON().payload } });
    });
    await page.goto('/admin/titles/' + titleId + '/episodes');
    const edit = page.getByRole('button', { name: strings.admin.edit, exact: true });
    await expect(edit).toBeEnabled();
    latest.version = '10';
    latest.name = 'Tên thay đổi sau khi tải danh sách';
    await edit.click();
    const resume = page.getByRole('button', { name: r.resume });
    await resume.click();
    await expect(page.getByText(r.loadFailed)).toBeVisible();
    await expect(page.locator('#episode-name')).toHaveCount(0);
    await resume.click();
    await expect(page.getByText(r.compare)).toBeVisible();
    await expect(page.getByText(latest.name, { exact: true })).toBeVisible();
    await expect(page.locator('#episode-name')).toHaveValue(mine);
    await expect(page.locator('#episode-name')).toBeDisabled();
    expect(writes).toEqual([]);
    expect(reads).toBe(2);
  });

test('M16 keeps the selected cut and protects unsaved Vietnamese markers across layouts', async ({ page }) => {
  await fixtures(page);
  const path = '/admin/titles/' + titleId;
  const videoAssetId = batchId(51);
  const base = '**/api/v1/admin/video-assets/' + videoAssetId;
  const hlsManifestUrl = '/hls/admin/video-assets/' + videoAssetId + '/master.m3u8';
  const binding = { videoAssetId, titleId, episodeId, ordinal: 1, activationGeneration: '2', attempt: '1',
    setRevision: '0', reviewRevision: '0', status: 'PENDING', tracks: [] };
  const asset = { id: videoAssetId, titleId, episodeId, status: 'READY', durationSeconds: 24,
    active: true, retired: false, candidate: false, createdAt: '2026-12-12T07:00:00Z' };
  let opened = 0;
  let writes = 0;
  await page.route('**/api/v1' + path, route => route.fulfill({ json: {
    ...detail, genres: adminGenres, contentType: 'TV_SEASON', episode: null, episodeCount: 1, franchiseRole: null
  } }));
  await page.route('**/api/v1' + path + '/episodes?*', route => route.fulfill({ json: {
    items: [{ ...adminEpisode, currentReadyAssetId: videoAssetId, activationGeneration: '2', candidateCount: 0 }],
    orderVersion: '8', page: onePage
  } }));
  await page.route('**/api/v1/admin/video-assets?*', route => route.fulfill({ json: { items: [asset], page: onePage } }));
  await page.route(base + '/subtitles', route => route.fulfill({ json: {
    ...binding, hardCleanupRequired: false, previewTrackIds: []
  } }));
  await page.route(base + '/vietsub-review', route => route.fulfill({ json: binding }));
  await page.route(base + '/preview', route => {
    opened++;
    return route.fulfill({ json: { ...binding, hlsManifestUrl, durationSeconds: 24 } });
  });
  await page.route(base + '/markers', route => {
    if (route.request().method() !== 'GET') {
      writes++;
      return route.fulfill({ status: 409, json: { code: 'MARKER_CONFLICT', message: 'Conflict' } });
    }
    return route.fulfill({ json: { ...binding, orderVersion: '8', active: true, playableEndMs: 24100,
      revision: '0', confirmedRevision: '0', sourceStreams: [] } });
  });
  // Leave media pending for manual entry. Chrome stack coverage checks actual frame presentation separately.
  await page.route('**' + hlsManifestUrl, () => {});
  await page.goto(path + '/episodes');
  await page.locator('#versions-' + episodeId).press('Enter');
  await page.getByRole('button', { name: 'Mốc và chương · Bản A' }).press('Enter');
  const editor = page.getByRole('region', { name: 'Mốc và chương' });
  await editor.getByRole('button', { name: 'Thêm chương' }).press('Enter');
  const name = editor.getByLabel('Tên chương 1');
  await name.focus();
  await name.dispatchEvent('compositionstart');
  await page.keyboard.insertText('Đường về phía biển');
  await name.dispatchEvent('compositionend', { data: 'Đường về phía biển' });
  await editor.getByLabel('Mốc chương 1', { exact: true }).fill('00:24.099');
  const save = editor.getByRole('button', { name: 'Lưu nháp mốc' });
  await expect(save).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Mốc và chương', exact: true })).toBeDisabled();
  await scan(page);
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  for (const width of [320, 390, 768, 1024, 1440, 720]) {
    await page.setViewportSize({ width, height: width === 720 ? 480 : 880 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await save.press('Enter');
  await expect(editor.getByText(/Nội dung đang sửa vẫn được giữ/)).toBeVisible();
  await expect(name).toHaveValue('Đường về phía biển');
  await editor.getByRole('button', { name: 'Tải lại mốc' }).click();
  await editor.getByRole('button', { name: 'Quay lại', exact: true }).press('Enter');
  await expect(name).toHaveValue('Đường về phía biển');
  expect({ opened, writes }).toEqual({ opened: 1, writes: 1 });
});

test('S5 confirms the checked pages once, separates a lost response and keeps keyboard access', async ({ page }) => {
  await fixtures(page);
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  const path = '/admin/titles/' + titleId;
  const rows = Array.from({ length: 101 }, (_, i) => ({
    ...adminEpisode, id: batchId(i + 1), ordinal: i + 1, displayLabel: String(i + 1),
    name: 'Chuyến tàu băng qua đèo Hải Vân', status: i < 66 ? 'ARCHIVED' : 'DRAFT',
    currentReadyAssetId: batchId(1000 + i), activationGeneration: '2', candidateCount: 0
  }));
  const checked: string[] = [];
  const writes: string[] = [];
  await page.route('**/api/v1' + path, route => route.fulfill({ json: {
    ...detail, genres: adminGenres, contentType: 'TV_SEASON', episode: null, episodeCount: rows.length, franchiseRole: null
  } }));
  await page.route('**/api/v1' + path + '/episodes?*', route => {
    const index = Number(new URL(route.request().url()).searchParams.get('page'));
    return route.fulfill({ json: { orderVersion: '8', items: rows.slice(index * 100, (index + 1) * 100),
      page: { ...onePage, page: index, totalPages: 2, totalElements: rows.length } } });
  });
  await page.route('**/api/v1' + path + '/publication?*', route => {
    const id = new URL(route.request().url()).searchParams.get('episodeId');
    const ep = rows.find(item => item.id === id)!;
    checked.push(ep.id);
    const eligible = ep.ordinal !== 68;
    return route.fulfill({ json: {
      titleId, type: 'TV_SEASON', titleStatus: title.status, titleVersion: title.version, orderVersion: '8',
      scope: 'EPISODE', publicationSnapshot: 'a'.repeat(64), reasons: eligible ? [] : ['VIETSUB_REQUIRED'],
      episodes: [{ episodeId: ep.id, episodeVersion: ep.version, ordinal: ep.ordinal, episodeStatus: ep.status,
        activeVideoAssetId: ep.currentReadyAssetId, activationGeneration: '2', eligible, attempt: '1',
        reviewRevision: '3', setRevision: '2', mode: 'SIDECAR' }]
    } });
  });
  await page.route('**/api/v1' + path + '/publish', route => {
    const ep = rows.find(item => item.id === route.request().postDataJSON().episode.episodeId)!;
    writes.push(ep.id);
    ep.status = 'PUBLISHED';
    if (writes.length === 2) return route.abort();
    return route.fulfill({ json: { scope: 'EPISODE', id: ep.id, status: 'PUBLISHED', version: '10' } });
  });
  await page.goto(path + '/episodes');
  const launch = page.locator('#release-studio');
  await launch.focus();
  await launch.press('Enter');
  await page.getByRole('button', { name: '2 · Công khai tập' }).click();
  await page.getByRole('button', { name: 'Chọn tất cả trên mọi trang' }).click();
  await page.getByRole('button', { name: 'Kiểm tra trước khi xác nhận · 35' }).click();
  const submit = page.getByRole('button', { name: 'Xác nhận công khai · 34' });
  await expect(submit).toBeEnabled({ timeout: 15000 });
  expect(checked).toEqual(rows.slice(66).map(item => item.id));
  expect(writes).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Xác nhận · Công khai' })).toBeFocused();
  for (const width of [320, 390, 768, 1024, 1440, 720]) {
    await page.setViewportSize({ width, height: width === 720 ? 480 : 880 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await submit.focus();
  await submit.press('Enter');
  await expect(page.getByRole('heading', { name: 'Kết quả · Công khai' })).toBeFocused();
  await expect(page.getByText(/Thành công 1/)).toHaveText(/Bị chặn 1.*Chưa gửi 32.*Thành công 1.*Chưa xác định 1/);
  expect(writes).toEqual([batchId(67), batchId(69)]);
  expect(checked.slice(35)).toEqual([batchId(69)]);
  await page.getByRole('button', { name: 'Đóng kết quả' }).click();
  await page.getByRole('button', { name: 'Tập phim', exact: true }).click();
  await expect(launch).toBeFocused();
});
