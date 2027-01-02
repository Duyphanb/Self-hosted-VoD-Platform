import axe from 'axe-core';
import { controls } from '../src/strings/playerControls';
import { vietnameseStrings as strings } from '../src/strings/vi';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The player's HLS protocol in real browsers with real hls.js and real XHRs (ADR-011 D1-D4, D7, D8).
 * Segments are held open by the test server, so these cases prove transport and authentication, not
 * decoding; the decoding smoke in desktop Chrome is #125.
 */

interface HlsRequest {
  path: string;
  label: string;
  hasCookie: boolean;
  hasQuery: boolean;
  status: number;
}

const MANIFEST_A = '/hls/video-assets/asset-a/master.m3u8';
const MANIFEST_B = '/hls/video-assets/asset-b/master.m3u8';
/** The resume position is 12 s and segments last 6 s, so loading starts with the third segment. */
const SEGMENT_A = '/hls/video-assets/asset-a/segments/seg_00002.ts';
const SEGMENT_B = '/hls/video-assets/asset-b/segments/seg_00002.ts';
const ASSET_B = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
/** hls.js 1.7.4 schedules its first fragment error retry after 1 s; waiting longer catches an extra send. */
const PAST_NEXT_RETRY_MS = 2500;

async function control(request: APIRequestContext, value: Record<string, unknown>) {
  await request.post('/__test/control', { data: value });
}

async function hlsRequests(request: APIRequestContext): Promise<HlsRequest[]> {
  const response = await request.get('/__test/hls');
  return (await response.json()).requests;
}

async function serverCount(request: APIRequestContext, operation: 'refresh' | 'playback'): Promise<number> {
  const response = await request.get('/__test/state');
  return (await response.json()).counts[operation] ?? 0;
}

async function refreshCount(request: APIRequestContext): Promise<number> {
  return serverCount(request, 'refresh');
}

async function signIn(page: Page, user = 'Alice') {
  await page.goto('/e2e/player.html');
  await expect(page.getByTestId('initializing')).toHaveText('false');
  await page.getByRole('button', { name: `Sign in ${user}`, exact: true }).click();
  await expect(page.getByTestId('identity')).toHaveText(user.toLowerCase());
}

async function openPlayer(page: Page) {
  await page.getByRole('button', { name: 'Open player', exact: true }).click();
  await expect(page.locator('video')).toBeAttached();
}

/** The answered requests for `path`, as "token label -> status" pairs. */
async function attempts(request: APIRequestContext, path: string): Promise<string[]> {
  const requests = await hlsRequests(request);
  return requests
    .filter(entry => entry.path === path && entry.status !== 0)
    .map(entry => `${entry.label} -> ${entry.status}`);
}

/** Every request for `path`, including one that the server still holds open ("held"). */
async function allAttempts(request: APIRequestContext, path: string): Promise<string[]> {
  const requests = await hlsRequests(request);
  return requests
    .filter(entry => entry.path === path)
    .map(entry => `${entry.label} -> ${entry.status === 0 ? 'held' : entry.status}`);
}

async function openPlayerAndWaitForSegment(page: Page, request: APIRequestContext) {
  await openPlayer(page);
  await expect.poll(() => allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> held']);
}

function playerAlert(page: Page) {
  return page.getByRole('alert').filter({ hasNotText: strings.auth.restoreFailed });
}

test.beforeEach(async ({ request }) => {
  await request.post('/__test/reset');
});

test('a subtitle 401 and refresh 503 stop at one refresh until manual retry', async ({ page, request }) => {
  const body = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nChào\n\n';
  let reads = 0;
  await page.route('**/episodes/*/playback', async route => {
    const response = await route.fetch();
    const info = await response.json();
    const track = { id: ASSET_B, language: 'vi', label: 'Tiếng Việt', forced: false, default: true,
      path: `/video-assets/${info.videoAssetId}/subtitles/1/${ASSET_B}`, byteLength: Buffer.byteLength(body) };
    await route.fulfill({ response, json: { ...info, vietsubMode: 'SIDECAR', subtitles: [track] } });
  });
  await page.route('**/video-assets/*/subtitles/*/*', async route => {
    if (++reads === 1) return route.fulfill({ status: 401 });
    await route.fulfill({ contentType: 'text/vtt', body });
  });
  await signIn(page);
  await control(request, { refreshStatus: 503 });
  const before = await refreshCount(request);
  await openPlayerAndWaitForSegment(page, request);
  await expect(playerAlert(page)).toContainText(strings.vietsub.failed(strings.vietsub.dialogue));
  await expect(page.getByTestId('identity')).toHaveText('alice');
  expect(await refreshCount(request)).toBe(before + 1);
  expect(reads).toBe(1);
  await page.getByRole('button', { name: strings.common.retry + ' ' + strings.vietsub.dialogue }).click();
  await expect(page.locator('.vod-subtitles')).toHaveText('Chào');
  expect(reads).toBe(2);
  expect(await attempts(request, MANIFEST_A)).toHaveLength(1);
});

test('a stale Vietsub revision reloads both layers once without restarting HLS', async ({ page, request }) => {
  const dialogue = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
  const forced = '43767b3b-00d2-42d3-a394-42931510c4bb';
  const reads: string[] = [];
  const body = (sign: boolean) => 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\n'
    + (sign ? '<b>Lối ra</b>\nLối ra' : 'Lối ra\n<i>Chào</i> &amp; <u>bạn</u>') + '\n\n';
  let revision = 0;
  await page.route('**/episodes/*/playback', async route => {
    const response = await route.fetch();
    const info = await response.json();
    revision++;
    const generation = Math.min(revision, 2);
    const subtitles = [forced, dialogue].map(id => ({
      id, language: 'vi', label: 'Tiếng Việt', forced: id === forced, default: id === dialogue,
      path: `/video-assets/${info.videoAssetId}/subtitles/${generation}/${id}`,
      byteLength: Buffer.byteLength(body(id === forced))
    }));
    await route.fulfill({ response, json: { ...info, vietsubMode: 'SIDECAR',
      vietsubRevision: String(generation), subtitles } });
  });
  await page.route('**/video-assets/*/subtitles/*/*', async route => {
    const url = new URL(route.request().url());
    expect(url.search).toBe('');
    expect(url.pathname.startsWith('/api/v1/video-assets/')).toBe(true);
    const sign = url.pathname.endsWith(forced);
    const stale = url.pathname.includes('/subtitles/1/');
    reads.push((stale ? 'old' : 'new') + (sign ? ' signs' : ' dialogue'));
    if (stale && sign) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({ contentType: 'text/vtt', body: body(sign) });
  });
  await signIn(page);
  await openPlayerAndWaitForSegment(page, request);
  await expect.poll(() => reads.slice().sort()).toEqual(['new dialogue', 'new signs', 'old dialogue', 'old signs']);
  const overlay = page.locator('.vod-subtitles');
  await expect(overlay.locator('b')).toHaveText('Lối ra');
  await expect(overlay.locator('i')).toHaveText('Chào');
  await expect(overlay.locator('u')).toHaveText('bạn');
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) =>
    (video.textTracks[0]?.cues?.[0] as VTTCue | undefined)?.text
  )).toBe('<b>Lối ra</b>\n<i>Chào</i> &amp; <u>bạn</u>');
  expect(revision).toBe(2);
  const confirmed = page.waitForResponse('**/episodes/*/playback');
  await openPlayer(page);
  await confirmed;
  await expect.poll(() => revision).toBe(3);
  await expect(overlay.locator('b')).toHaveText('Lối ra');
  expect(await attempts(request, MANIFEST_A)).toHaveLength(1);
  await page.getByRole('button', { name: 'Sign in Bob' }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('video track')).toHaveCount(0);
  expect(reads).toHaveLength(4);
});

for (const state of ['invalid', 'withdrawn', 'replaced'] as const) {
  test(`a 404 followed by ${state} playback removes even the successful layer`, async ({ page, request }) => {
    const body = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nChào\n\n';
    const forced = '43767b3b-00d2-42d3-a394-42931510c4bb';
    const revisions: string[] = [];
    let playback = 0;
    await page.route('**/episodes/*/playback', async route => {
      const response = await route.fetch();
      const info = await response.json();
      playback++;
      if (playback === 2) {
        if (state === 'withdrawn') return route.fulfill({ status: 404 });
        if (state === 'replaced') return route.fulfill({ response, json: {
          ...info, videoAssetId: ASSET_B, hlsManifestUrl: `/hls/video-assets/${ASSET_B}/master.m3u8`
        } });
        return route.fulfill({ response, json: { ...info, vietsubMode: 'SIDECAR', subtitles: [] } });
      }
      const revision = playback < 4 ? '1' : '2';
      const subtitles = [ASSET_B, forced].map(id => ({
        id, language: 'vi', label: 'Tiếng Việt', forced: id === forced, default: id !== forced,
        path: `/video-assets/${info.videoAssetId}/subtitles/${revision}/${id}`, byteLength: Buffer.byteLength(body)
      }));
      await route.fulfill({ response, json: {
        ...info, vietsubMode: 'SIDECAR', vietsubRevision: revision, subtitles
      } });
    });
    const overlay = page.locator('.vod-subtitles');
    await page.route('**/video-assets/*/subtitles/*/*', async route => {
      revisions.push(route.request().url().split('/').at(-2)!);
      if (route.request().url().endsWith('/1/' + forced)) {
        await expect(overlay).toHaveText('Chào');
        return route.fulfill({ status: 404 });
      }
      await route.fulfill({ contentType: 'text/vtt', body });
    });
    await signIn(page);
    await openPlayerAndWaitForSegment(page, request);
    await expect(page.getByText(strings.vietsub.invalid)).toBeVisible();
    await expect(overlay).toHaveCount(0);
    await expect(page.locator('video track')).toHaveCount(0);
    expect(playback).toBe(2);
    expect(revisions).toEqual(['1', '1']);

    // Neither a repeated answer nor the new revision should revive the two retired URLs.
    const repeated = page.waitForResponse('**/episodes/*/playback');
    await openPlayer(page);
    await (await repeated).finished();
    await openPlayer(page);
    await expect(overlay).toHaveText('Chào');
    await expect.poll(() => revisions).toEqual(['1', '1', '2', '2']);
    expect(playback).toBe(4);
    expect(await attempts(request, MANIFEST_A)).toHaveLength(1);
  });
}

test('every HLS request carries the bearer token, with no cookie and no token in the URL', async ({
  page,
  request
}) => {
  await signIn(page);
  await openPlayer(page);

  await expect.poll(async () => (await hlsRequests(request)).map(entry => entry.path)).toEqual([
    MANIFEST_A,
    SEGMENT_A
  ]);
  const requests = await hlsRequests(request);
  expect(requests.every(entry => entry.label === 'alice-1')).toBe(true);
  expect(requests.some(entry => entry.hasCookie || entry.hasQuery)).toBe(false);

  const video = page.locator('video');
  expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  expect(await video.evaluate((element: HTMLVideoElement) => element.src.startsWith('blob:'))).toBe(true);
  await expect(page.getByRole('status')).toHaveText(strings.player.loadingVideo);
});

test('a manifest 401 refreshes once and retries with the new token', async ({ page, request }) => {
  await signIn(page);
  const refreshesBefore = await refreshCount(request);
  await control(request, { expireOnPlayback: true });

  await openPlayer(page);

  await expect.poll(() => attempts(request, MANIFEST_A)).toEqual(['alice-1 -> 401', 'alice-2 -> 200']);
  expect(await refreshCount(request)).toBe(refreshesBefore + 1);
  await expect(playerAlert(page)).toHaveCount(0);
});

test('a segment 401 refreshes once and retries the segment with the new token', async ({ page, request }) => {
  await signIn(page);
  const refreshesBefore = await refreshCount(request);
  await control(request, { expireAfterManifest: true });

  await openPlayer(page);

  await expect.poll(() => allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 401', 'alice-2 -> held']);
  expect(await refreshCount(request)).toBe(refreshesBefore + 1);
  await expect(playerAlert(page)).toHaveCount(0);
});

test('a manifest 401 on the retry ends the session', async ({ page, request }) => {
  await signIn(page);
  await control(request, { hlsUnauthorized: true });

  await openPlayer(page);

  await expect(playerAlert(page)).toContainText(strings.player.signInAgain);
  await expect(page.getByTestId('identity')).toHaveText('signed-out');
  expect(await attempts(request, MANIFEST_A)).toEqual(['alice-1 -> 401', 'alice-2 -> 401']);
});

test('a segment 401 on the retry ends the session after exactly two sends', async ({ page, request }) => {
  await signIn(page);
  await openPlayerAndWaitForSegment(page, request);

  await control(request, { segmentsUnauthorized: true, releaseSegments: true });

  await expect(playerAlert(page)).toContainText(strings.player.signInAgain);
  await expect(page.getByTestId('identity')).toHaveText('signed-out');
  await page.waitForTimeout(PAST_NEXT_RETRY_MS);
  expect(await allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 401', 'alice-2 -> 401']);
});

test('a refresh 503 after a segment 401 stops at once and keeps the session', async ({ page, request }) => {
  await signIn(page);
  await control(request, { expireAfterManifest: true, refreshStatus: 503 });

  await openPlayer(page);

  await expect(playerAlert(page)).toContainText(strings.player.fetchError);
  await expect(page.getByTestId('identity')).toHaveText('alice');
  await page.waitForTimeout(PAST_NEXT_RETRY_MS);
  expect(await allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 401']);
});

test('a segment 503 is retried with the hls.js backoff and does not stop the player', async ({
  page,
  request
}) => {
  await signIn(page);
  await control(request, { segmentFailures: [503] });

  await openPlayer(page);

  await expect.poll(() => allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 503', 'alice-1 -> held']);
  await expect(playerAlert(page)).toHaveCount(0);
  await expect(page.getByRole('status')).toHaveText(strings.player.loadingVideo);
});

test('a refresh 503 keeps the session and Retry recovers', async ({ page, request }) => {
  await signIn(page);
  await control(request, { expireOnPlayback: true, refreshStatus: 503 });

  await openPlayer(page);

  await expect(playerAlert(page)).toContainText(strings.player.fetchError);
  await expect(page.getByTestId('identity')).toHaveText('alice');
  await control(request, { refreshStatus: null });
  await playerAlert(page).getByRole('button', { name: strings.common.retry }).click();

  await expect.poll(() => attempts(request, MANIFEST_A)).toEqual([
    'alice-1 -> 401',
    'alice-1 -> 401',
    'alice-2 -> 200'
  ]);
  await expect(playerAlert(page)).toHaveCount(0);
});

test('a 404 after the asset was replaced reloads the new asset at the current position', async ({
  page,
  request
}) => {
  await signIn(page);
  await openPlayerAndWaitForSegment(page, request);

  await control(request, { currentAsset: ASSET_B, releaseSegments: true });

  await expect.poll(() => attempts(request, MANIFEST_B)).toEqual(['alice-1 -> 200']);
  await expect.poll(() => allAttempts(request, SEGMENT_B)).toEqual(['alice-1 -> held']);
  await expect(playerAlert(page)).toHaveCount(0);
  await page.waitForTimeout(PAST_NEXT_RETRY_MS);
  expect(await allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 404']);
  expect(await serverCount(request, 'playback')).toBe(2);
});

for (const cut of ['SAME', 'NEW'] as const) {
  test('S5 ' + cut + ' shares one playback read across overlapping progress 409 and HLS 404', async ({
    page, request
  }) => {
    await signIn(page);
    await openPlayerAndWaitForSegment(page, request);
    const saves: unknown[] = [];
    await page.route('**/episodes/*/progress', route => {
      saves.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { status: 409, code: 'VIDEO_ASSET_NOT_CURRENT',
        message: 'Selection changed', timestamp: new Date().toISOString() } });
    });
    let reads = 0;
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/episodes/*/playback', async route => {
      reads += 1;
      await wait;
      const response = await route.fetch();
      const fresh = await response.json();
      return route.fulfill({ response, json: { ...fresh, activationGeneration: '2',
        timelineId: cut === 'SAME' ? fresh.timelineId : '13826e87-54c5-44ee-8f38-42376e777c21' } });
    });
    // The fixture deliberately holds actual hls.js segment requests. Supply only the media clock events.
    await page.locator('video').evaluate(video => {
      Object.defineProperty(video, 'currentTime', { configurable: true, value: 12, writable: true });
      video.dispatchEvent(new Event('playing'));
      video.dispatchEvent(new Event('pause'));
    });
    try {
      await expect.poll(() => reads).toBe(1);
      await control(request, { currentAsset: ASSET_B, releaseSegments: true });
      await expect.poll(() => attempts(request, SEGMENT_A)).toEqual(['alice-1 -> 404']);
      await expect.poll(() => page.locator('video').evaluate(node => node.getAttribute('src'))).toBeFalsy();
    } finally {
      release();
    }
    const segment = cut === 'SAME' ? SEGMENT_B : SEGMENT_B.replace('00002', '00000');
    await expect.poll(() => allAttempts(request, segment)).toEqual(['alice-1 -> held']);
    expect(reads).toBe(1);
    expect(await serverCount(request, 'playback')).toBe(2);
    expect(saves).toEqual([expect.objectContaining({ activationGeneration: '1', currentSeconds: 12 })]);
    await expect(playerAlert(page)).toHaveCount(0);
  });
}

test('a 404 without a current asset shows that the video is no longer available', async ({
  page,
  request
}) => {
  await signIn(page);
  await openPlayerAndWaitForSegment(page, request);

  await control(request, { currentAsset: 'none', playbackStatus: 409, releaseSegments: true });

  await expect(playerAlert(page)).toContainText(strings.player.unavailable);
  await page.waitForTimeout(PAST_NEXT_RETRY_MS);
  expect(await allAttempts(request, SEGMENT_A)).toEqual(['alice-1 -> 404']);
  expect(await serverCount(request, 'playback')).toBe(2);
});

test('another account signing in destroys the player and sends no request with its token', async ({
  page,
  request
}) => {
  await signIn(page);
  await openPlayerAndWaitForSegment(page, request);

  await page.getByRole('button', { name: 'Sign in Bob', exact: true }).click();

  await expect(page.getByTestId('identity')).toHaveText('bob');
  await expect(playerAlert(page)).toContainText(strings.player.accountChanged);
  await control(request, { releaseSegments: true });
  const requests = await hlsRequests(request);
  expect(requests.some(entry => entry.label.startsWith('bob'))).toBe(false);
});

test('player mode, keyboard theater and narrow reflow do not open a second stream', async ({ page, request }) => {
  await signIn(page);
  await openPlayer(page);
  await expect.poll(() => attempts(request, MANIFEST_A)).toEqual(['alice-1 -> 200']);
  const video = page.locator('video');
  const bar = page.locator('.vod-bar');
  if (process.env.VITE_PLAYER_CONTROLS !== 'custom') {
    await expect(video).toHaveAttribute('controls', '');
    await expect(bar).toHaveCount(0);
    return;
  }
  await expect(video).not.toHaveAttribute('controls');
  await expect(page.getByRole('button', { name: 'Phím tắt' })).toHaveCount(0);
  await page.getByRole('button', { name: controls.theater }).focus();
  await page.keyboard.press('t');
  await expect(page.getByRole('button', { name: controls.theater })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('vod-frame')))
    .toBe(true);
  await expect(page.getByRole('button', { name: controls.exitFull })).toBeVisible();
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('slider', { name: controls.volume })).toBeVisible();
  await page.addScriptTag({ content: axe.source });
  const issues = await page.evaluate(async () => {
    const scanner = (window as Window & { axe?: typeof axe }).axe;
    if (!scanner) throw new Error('axe was not loaded');
    const result = await scanner.run('.vod-frame');
    return result.violations.map(item => item.id);
  });
  expect(issues).toEqual([]);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  expect(await bar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await attempts(request, MANIFEST_A)).toEqual(['alice-1 -> 200']);
  expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
});
