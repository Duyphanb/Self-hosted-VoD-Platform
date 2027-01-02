import { vietnameseStrings as strings } from '../src/strings/vi';
import { expect, test, type CDPSession, type Locator } from '@playwright/test';
import {
  audioGrowsThroughout, installPlaybackMonitor, media, sampleCadenceIsNormal, type PlaybackFault
} from './chrome-smoke-media';
import {
  hasBearer, issuedToken, loginRoute, recovery, refreshRoute, segmentInterval, tokenTimes, watchTraffic
} from './chrome-smoke-traffic';

const codec = 'video/mp4; codecs="avc1.64001E, mp4a.40.2"';
const accessTtl = 60_000;
const clockSkew = 5_000;
const saveCadence = 10_000;
const expiryMargin = 1_000;
const segmentLatency = 4_500;
const refreshLatency = 6_000;
const lateProgressLatency = 18_000;
const fixtureFrameRate = 24;
// Seek back into the buffered range: playback alone never moves backwards, and the save stays far below 90
// percent whichever segment the expiry hit (the recovered segment and the seek position vary with the start phase).
const seekBackSeconds = 30;
const seekedTimeout = 10_000;
// Saves carry whole seconds; the first pause of the pause/resume step is more than two seconds earlier.
const pauseSaveTolerance = 1.5;
// The pause/resume step plays about three seconds after the seek; anything near seekBackSeconds is a stall.
const maxPlayAfterSeekSeconds = 10;

function fixtureId(name: string): string {
  const value = process.env[name] ?? '';
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value)) {
    throw new Error('Invalid disposable fixture ID');
  }
  return value;
}

function report(data: object): void {
  console.log('CHROME_SMOKE ' + JSON.stringify(data));
}

async function checkpoint<T>(label: string, action: () => Promise<T>): Promise<T> {
  try {
    return await test.step(label, action);
  } catch (error) {
    report({ failed: label });
    throw error;
  }
}

function waitUntil(at: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, at - Date.now())));
}

function shapeTraffic(cdp: CDPSession, rules: [string, number][]) {
  return cdp.send('Network.emulateNetworkConditionsByRule', {
    offline: false,
    matchedNetworkConditions: rules.map(([urlPattern, latency]) => ({
      urlPattern, latency, downloadThroughput: -1, uploadThroughput: -1
    }))
  });
}

async function playing(video: Locator): Promise<void> {
  await video.press('Space');
  await expect.poll(async () => (await media(video)).paused).toBe(false);
}

test('Chrome plays the uploaded asset and recovers expired HLS playback', async ({ page, browser, baseURL }) => {
  const origin = baseURL!;
  const movie = fixtureId('VOD_CHROME_MOVIE_ID');
  const episode = fixtureId('VOD_CHROME_EPISODE_ID');
  const asset = fixtureId('VOD_CHROME_ASSET_ID');
  const watch = `/watch/${episode}`;
  const playbackRoute = `/api/v1/episodes/${episode}/playback`;
  const progressRoute = `/api/v1/episodes/${episode}/progress`;
  const hlsPrefix = `/hls/video-assets/${asset}/`;
  const traffic = watchTraffic(page, origin, hlsPrefix, [loginRoute, progressRoute, playbackRoute]);
  const video = page.locator('video');
  const mediaErrors: PlaybackFault[] = [];
  const segments: [string, number] = [origin + hlsPrefix + 'segments/*', segmentLatency];
  report({ chrome: browser.version() });

  await checkpoint('Chrome supports H.264 and AAC', async () => {
    const supported = await page.evaluate(value => MediaSource.isTypeSupported(value)
      && document.createElement('video').canPlayType(value) !== '', codec);
    expect(supported).toBe(true);
  });

  const cdp = await checkpoint('Install playback observers and shape segment traffic', async () => {
    await installPlaybackMonitor(page, mediaErrors);
    const session = await page.context().newCDPSession(page);
    const cpuRate = Number(process.env.VOD_CHROME_TEST_CPU_RATE ?? 1);
    if (!Number.isFinite(cpuRate) || cpuRate < 1 || cpuRate > 8) {
      throw new Error('Invalid Chrome CPU throttling rate');
    }
    if (cpuRate > 1) {
      await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    }
    await shapeTraffic(session, [segments]);
    return session;
  });

  const originalToken = await checkpoint('Real UI login and uploaded asset start paused', async () => {
    await page.goto('/login');
    await page.getByLabel(strings.auth.email, { exact: true }).fill(process.env.VOD_CHROME_EMAIL ?? '');
    await page.getByLabel(strings.auth.password, { exact: true }).fill(process.env.VOD_CHROME_PASSWORD ?? '');
    const loginResponse = page.waitForResponse(response => new URL(response.url()).pathname === loginRoute
      && response.request().method() === 'POST');
    await page.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
    const login = await loginResponse;
    expect(new URL(login.url()).origin === origin).toBe(true);
    const token = await issuedToken(login);
    if (!token) {
      throw new Error('Missing fixture login credential');
    }
    await expect(page.getByRole('button', { name: strings.layout.accountMenu + ' Newman Catalog Admin', exact: true })).toBeVisible();
    await page.getByRole('link', { name: strings.viewer.browse, exact: true }).click();
    await page.getByRole('link', { name: 'Chrome playback smoke' }).first().click();
    // Stay in the login document: the 401 checkpoints below measure the token this login issued.
    await page.getByRole('link', { name: strings.layout.watch, exact: true }).click();
    await expect(page).toHaveURL(origin + watch);
    await expect.poll(async () => (await media(video)).ready, { timeout: 22_000 }).toBeGreaterThanOrEqual(2);
    expect(traffic.current().some(exchange => exchange.route === hlsPrefix + 'master.m3u8'
      && exchange.response?.status() === 200)).toBe(true);
    const paused = await media(video);
    expect(paused.paused).toBe(true);
    expect(paused.error).toBeNull();
    expect(Math.abs(paused.duration - 120)).toBeLessThanOrEqual(2);
    return token;
  });

  const alignment = await checkpoint('User starts playback', async () => {
    const { issued, expires } = tokenTimes(originalToken);
    const expectedExpiration = Math.min(expires, issued + accessTtl) + clockSkew;
    // Aim the native start near a useful phase; actual traffic shaping uses the observed playing event.
    if (await video.getAttribute('controls') === null) {
      await expect(page.locator('.vod-frame')).toBeFocused();
      await page.keyboard.press('f');
      await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('vod-frame')))
        .toBe(true);
      await page.keyboard.press('f');
      await expect.poll(() => page.evaluate(() => !document.fullscreenElement)).toBe(true);
    }
    await video.focus();
    await shapeTraffic(cdp, [segments, [origin + refreshRoute, refreshLatency]]);
    const phase = expectedExpiration + expiryMargin - Date.now();
    await waitUntil(Date.now() + Math.max(0, phase % saveCadence));
    const start = await media(video);
    const started = performance.now();
    expect(start.paused).toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(async () => (await media(video)).paused).toBe(false);
    const monitor = await page.evaluate(() => window.chromeSmokePlayback);
    expect(monitor.startKey && monitor.pausedAtKey && !monitor.unexpectedPlay).toBe(true);
    return { start, started, issued, expires, expectedExpiration };
  });

  const { start, started, issued, expires, expectedExpiration } = alignment;
  const originalDocument = traffic.document();
  const loginCompleted = traffic.current().find(exchange => exchange.route === loginRoute)?.completed ?? 0;
  const originalExchanges = () => traffic.current(originalDocument)
    .filter(exchange => exchange.started > loginCompleted);
  const refreshCount = () => originalExchanges().filter(exchange => exchange.route === refreshRoute).length;
  await checkpoint('Phase the progress delay from the playing event', async () => {
    const playingAt = () => page.evaluate(() => window.chromeSmokePlayback.playingAt);
    await expect.poll(playingAt).not.toBeNull();
    const firstPlaying = (await playingAt())!;
    const ticksBeforeExpiry = Math.floor((expectedExpiration - firstPlaying) / saveCadence);
    const expectedOldBearerTick = firstPlaying + (ticksBeforeExpiry + 1) * saveCadence;
    // Shape between the last valid tick and the first expired tick.
    await waitUntil(expectedOldBearerTick - saveCadence / 2);
    expect(Date.now() < expectedOldBearerTick).toBe(true);
    await shapeTraffic(cdp, [segments, [origin + progressRoute, lateProgressLatency],
      [origin + refreshRoute, refreshLatency]]);
  });
  const recovered = await checkpoint('HLS 401 then one refresh then 200 on the same resource', async () => {
    await expect.poll(() => originalExchanges().some(exchange => exchange.route === refreshRoute
      && exchange.response?.status() === 200), { timeout: 28_000 }).toBe(true);
    const firstRefresh = originalExchanges().find(exchange => exchange.route === refreshRoute);
    const hlsDenialBeforeRefresh = () => originalExchanges().some(exchange => exchange.route.startsWith(hlsPrefix)
      && exchange.response?.status() === 401 && exchange.completed < (firstRefresh?.started ?? 0));
    expect(hlsDenialBeforeRefresh()).toBe(true);
    await shapeTraffic(cdp, []);
    const result = () => recovery(originalExchanges(), hlsPrefix, progressRoute);
    await expect.poll(() => result() !== null, { timeout: 32_000 }).toBe(true);
    const { hlsDenied, progressDenied, refresh, hlsRetry, progressRetry } = result()!;
    expect(refreshCount()).toBe(1);
    expect(expires - issued).toBe(accessTtl);
    await checkpoint('Rejected HLS request started after expiry and skew', async () => {
      expect(hlsDenied.sentAt >= expires + clockSkew).toBe(true);
    });
    expect(hlsDenied.completed < refresh.started).toBe(true);
    expect(progressDenied.started < refresh.completed && progressDenied.completed > refresh.completed).toBe(true);
    const fresh = await issuedToken(refresh.response);
    if (!fresh || fresh === originalToken) {
      throw new Error('Recovery did not issue a distinct credential');
    }
    expect(await hasBearer(hlsDenied, originalToken) && await hasBearer(progressDenied, originalToken)).toBe(true);
    await checkpoint('New bearer was sent before the late progress 401', async () => {
      expect(await hasBearer(hlsRetry, fresh)).toBe(true);
      expect(hlsRetry.started < progressDenied.completed && hlsRetry.sentAt < progressDenied.at).toBe(true);
    });
    expect(await hasBearer(progressRetry, fresh)).toBe(true);
    const sequence = [hlsDenied, refresh, hlsRetry, progressDenied, progressRetry]
      .sort((first, second) => first.completed - second.completed);
    for (const event of sequence) {
      report({ route: event.route, status: event.response?.status(), sentAt: event.sentAt, at: event.at });
    }
    return { refreshedBearer: fresh, hlsDenied, hlsRetry };
  });

  const { refreshedBearer, hlsDenied, hlsRetry } = recovered;
  const requestedAgain = () => originalExchanges().some(exchange =>
    exchange.route === hlsRetry.route && exchange.started > hlsRetry.started);
  const interval = await checkpoint('Find the recovered segment in the real media playlist', async () => {
    const playlist = originalExchanges().find(exchange => exchange.route === hlsPrefix + 'master.m3u8'
      && exchange.response?.status() === 200)?.response;
    if (!playlist) {
      throw new Error('Missing fixture media playlist response');
    }
    const range = await segmentInterval(playlist, hlsDenied);
    expect(start.seconds).toBeLessThan(range.start);
    expect(originalExchanges().some(exchange => exchange.route === hlsDenied.route
      && exchange.started < hlsDenied.started && exchange.response?.status() === 200)).toBe(false);
    return range;
  });

  await checkpoint('Recovered segment plays through without another request', async () => {
    const target = Math.max(start.seconds + 60, interval.end + 0.25);
    await expect.poll(async () => requestedAgain() || (await media(video)).seconds >= target, { timeout: 55_000 })
      .toBe(true);
    expect(requestedAgain()).toBe(false);
    const monitor = await page.evaluate(() => window.chromeSmokePlayback);
    expect(monitor.unexpectedSeek).toBe(false);
    const before = monitor.samples.filter(sample => sample.media <= interval.start).at(-1);
    const within = monitor.samples.find(sample => sample.media > interval.start && sample.media < interval.end);
    expect(Boolean(before && within && within.frames > before.frames)).toBe(true);
    expect((await media(video)).frames).toBeGreaterThan(within!.frames);
  });

  await checkpoint('At least 60 seconds of media at normal rate before seeking', async () => {
    const end = await media(video);
    const seconds = end.seconds - start.seconds;
    const wall = (performance.now() - started) / 1000;
    const monitor = await page.evaluate(() => window.chromeSmokePlayback);
    report({ mediaSeconds: seconds, wallSeconds: wall, framesStart: start.frames, framesEnd: end.frames,
      mediaError: end.error, audioDecoded: end.audioBytes > start.audioBytes,
      recoveredSegmentStart: interval.start, recoveredSegmentEnd: interval.end, mediaPosition: end.seconds });
    expect(seconds).toBeGreaterThanOrEqual(60);
    expect(end.rate).toBe(1);
    expect(seconds / wall).toBeGreaterThan(0.9);
    expect(seconds / wall).toBeLessThan(1.05);
    expect(end.frames - start.frames).toBeGreaterThan(seconds * fixtureFrameRate * 0.8);
    expect(monitor.samples.length > 10 && sampleCadenceIsNormal(monitor.samples, fixtureFrameRate)).toBe(true);
  });

  await checkpoint('Audio decoded during playback', async () => {
    const samples = await page.evaluate(() => window.chromeSmokePlayback.samples);
    const end = await media(video);
    expect(end.audible && end.audioBytes > start.audioBytes).toBe(true);
    expect(audioGrowsThroughout([
      { media: start.seconds, audioBytes: start.audioBytes },
      ...samples,
      { media: end.seconds, audioBytes: end.audioBytes }
    ])).toBe(true);
  });

  await checkpoint('HLS URLs have no query string', async () => {
    expect(traffic.safeHlsUrls()).toBe(true);
  });

  const seek = await checkpoint('Seek back with room to save below 90 percent', async () => {
    await checkpoint('No playback rate change before the explicit seek', async () => {
      expect(await page.evaluate(() => !window.chromeSmokePlayback.unexpectedRateChange)).toBe(true);
    });
    const { seconds, duration } = await media(video);
    const target = Math.floor(seconds) - seekBackSeconds;
    expect(target).toBeGreaterThan(0);
    // Leave room for the pause/resume step and the save, which must stay below 90 percent.
    expect(target + 6).toBeLessThan(duration * 0.9);
    const landedAt = await video.evaluate((element: HTMLVideoElement, { nextPosition, timeout }) => {
      if (window.chromeSmokePlayback.unexpectedSeek || window.chromeSmokePlayback.unexpectedRateChange) return null;
      // Arm the listener first, so only the seek requested here can resolve it.
      const seeked = new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('No seeked event after the explicit seek')), timeout);
        element.addEventListener('seeked', () => {
          clearTimeout(timer);
          resolve(element.currentTime);
        }, { once: true });
      });
      window.chromeSmokePlayback.seekAllowed = true;
      element.currentTime = nextPosition;
      return seeked;
    }, { nextPosition: target, timeout: seekedTimeout });
    if (landedAt === null) {
      throw new Error('Unexpected seek or rate change before the explicit seek');
    }
    expect(Math.abs(landedAt - target)).toBeLessThan(1);
    return { target, completedAt: Date.now() };
  });

  await checkpoint('Pause and resume playback', async () => {
    await video.press('Space');
    await expect.poll(async () => (await media(video)).paused).toBe(true);
    if (await video.getAttribute('controls') === null) {
      const before = (await media(video)).seconds;
      await video.press('j');
      await expect.poll(async () => Math.abs((await media(video)).seconds - before + 10)).toBeLessThan(1);
      await video.press('l');
      await expect.poll(async () => Math.abs((await media(video)).seconds - before)).toBeLessThan(1);
    }
    const pausedAt = (await media(video)).seconds;
    await playing(video);
    await expect.poll(async () => (await media(video)).seconds).toBeGreaterThan(pausedAt + 2);
  });

  const saved = await checkpoint('Persist the paused position below 90 percent', async () => {
    await video.press('Space');
    await expect.poll(async () => (await media(video)).paused).toBe(true);
    const paused = await media(video);
    // The final pause stays close to the rewound position, so a pre-seek save (at least seekBackSeconds later)
    // can never be mistaken for the save below.
    expect(paused.seconds - seek.target).toBeLessThan(maxPlayAfterSeekSeconds);
    // Any save committed after the seek back at the paused position counts: the pause save, or a timer tick in the
    // same second that made the pause save a duplicate. A pre-seek save still in flight started earlier and carries
    // a later position; the first pause's save is more than two seconds before the final pause.
    const committedNearPause = async (): Promise<number | null> => {
      for (const exchange of traffic.current()) {
        if (exchange.route !== progressRoute || exchange.request.method() !== 'PUT') continue;
        if (exchange.response?.status() !== 200 || exchange.sentAt < seek.completedAt) continue;
        const progress = await exchange.response.json();
        const position = Number(progress.currentSeconds);
        if (Number.isInteger(position) && Math.abs(position - paused.seconds) <= pauseSaveTolerance) {
          return position;
        }
      }
      return null;
    };
    await expect.poll(committedNearPause, { timeout: 15_000 }).not.toBeNull();
    const saved = (await committedNearPause())!;
    expect(saved).toBeGreaterThan(seek.target);
    expect(saved).toBeLessThan(paused.duration * 0.9);
    report({ savedSeconds: saved });
    return saved;
  });

  await checkpoint('Exactly one refresh through the end of the original document', async () => {
    await page.reload();
    expect(refreshCount()).toBe(1);
  });
  await checkpoint('No further request for the recovered segment before reload', async () => {
    expect(requestedAgain()).toBe(false);
  });

  await checkpoint('Cookie bootstrap supplies the new document playback request', async () => {
    const firstRequest = (route: string) => traffic.current().find(exchange => exchange.route === route);
    await expect.poll(() => Boolean(firstRequest(playbackRoute)?.completed), { timeout: 15_000 }).toBe(true);
    const bootstrap = firstRequest(refreshRoute);
    const playback = firstRequest(playbackRoute)!;
    expect(playback.document > originalDocument && bootstrap?.document === playback.document).toBe(true);
    expect(Boolean(bootstrap?.completed && bootstrap.completed < playback.started)).toBe(true);
    expect(playback.response?.status()).toBe(200);
    const token = await issuedToken(bootstrap?.response);
    await expect.poll(() => page.evaluate(
      routes => routes.every(route =>
        performance.getEntriesByName(new URL(route, location.origin).href, 'resource').length > 0),
      [refreshRoute, playbackRoute]
    )).toBe(true);
    expect(token !== null && token !== refreshedBearer && await hasBearer(playback, token)).toBe(true);
    report({ route: refreshRoute, status: bootstrap?.response?.status(), at: bootstrap?.at });
  });

  await checkpoint('Cookie bootstrap resumes near the committed position', async () => {
    await expect.poll(async () => Math.abs((await media(video)).seconds - saved), { timeout: 15_000 })
      .toBeLessThanOrEqual(3);
    const resumed = await media(video);
    expect(resumed.paused).toBe(true);
    report({ resumeSeconds: resumed.seconds });
  });

  await checkpoint('No media error in either document', async () => {
    expect(mediaErrors).toEqual([]);
    expect((await media(video)).error).toBeNull();
    expect(traffic.safeHlsUrls()).toBe(true);
  });
  await checkpoint('Exactly one cookie bootstrap in the new document', async () => {
    expect(traffic.current().filter(exchange => exchange.route === refreshRoute)).toHaveLength(1);
  });
  await checkpoint('An old watch bookmark redirects to the episode', async () => {
    await page.goto(`/movies/${movie}/watch`);
    await expect(page).toHaveURL(origin + watch);
    await expect.poll(async () => (await media(video)).ready, { timeout: 22_000 }).toBeGreaterThanOrEqual(2);
  });
});

test('Chrome publishes a series and checks the immediate successor before starting once', async ({ page }) => {
  const draft = fixtureId('VOD_CHROME_DRAFT');
  const title = fixtureId('VOD_CHROME_SERIES');
  const group = fixtureId('VOD_CHROME_GROUP');
  const first = fixtureId('VOD_CHROME_FIRST');
  const second = fixtureId('VOD_CHROME_SECOND');
  const third = fixtureId('VOD_CHROME_THIRD');
  const video = page.locator('video');
  const custom = process.env.VOD_CHROME_PLAYER_MODE === 'custom';
  const labelledPlayer = custom ? page.locator('.vod-frame') : video;
  const next = page.getByRole('button', { name: /Tập tiếp theo · Tập 2/ });
  const capture = async (screen: string) => {
    report({ seriesScreen: screen });
    const directory = process.env.VOD_SERIES_SHOTS;
    if (directory) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.screenshot({ path: directory + '/' + screen + '.png', fullPage: true });
    }
  };
  const readyPaused = async () => {
    await expect.poll(async () => (await media(video)).ready, { timeout: 22_000 }).toBeGreaterThanOrEqual(2);
    expect((await media(video)).paused).toBe(true);
  };
  await checkpoint('Publish prepared TV_SEASON in admin form', async () => {
    await page.goto('/login');
    await page.getByLabel(strings.auth.email, { exact: true }).fill(process.env.VOD_CHROME_EMAIL ?? '');
    await page.getByLabel(strings.auth.password, { exact: true }).fill(process.env.VOD_CHROME_PASSWORD ?? '');
    await page.getByRole('button', { name: strings.auth.signIn, exact: true }).click();
    await expect(page.getByRole('button', { name: strings.layout.accountMenu + ' Newman Catalog Admin', exact: true })).toBeVisible();
    await page.goto('/admin/titles/' + draft + '/edit');
    await expect(page.getByLabel(strings.series.expected)).toHaveValue('6');
    await expect(page.getByLabel(strings.catalog.status, { exact: true }).locator('option[value=PUBLISHED]'))
      .toHaveCount(0);
    await page.goto('/admin/titles/' + draft + '/episodes');
    await page.getByRole('button', { name: 'Chọn bản và công khai' }).click();
    await page.getByRole('button', { name: 'Kiểm tra công khai tựa' }).click();
    const saved = page.waitForResponse(r =>
      r.url().endsWith('/admin/titles/' + draft + '/publish') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Xác nhận công khai' }).click();
    expect((await saved).status()).toBe(200);
  });
  await checkpoint('M16 uses the presented frame on authenticated Admin HLS', async () => {
    let opens = 0;
    const count = (request: { url(): string }) => {
      if (request.url().endsWith('/preview')) opens++;
    };
    page.on('request', count);
    await page.goto('/admin/titles/' + title + '/episodes');
    await page.locator('#versions-' + first).press('Enter');
    await page.getByRole('button', { name: 'Mốc và chương · Bản A' }).press('Enter');
    const markers = page.getByRole('region', { name: 'Mốc và chương' });
    const input = markers.getByLabel('Bắt đầu mở đầu', { exact: true });
    await expect(input).toBeVisible();
    await readyPaused();
    await input.fill('00:02.000');
    await markers.getByRole('button', { name: 'Tua đến Bắt đầu mở đầu' }).click();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
      !v.seeking && Math.abs(v.currentTime - 2) < 0.05)).toBe(true);
    const shown = await video.evaluate(async (v: HTMLVideoElement) => {
      v.muted = true;
      const sample = new Promise<number>(resolve => {
        const next: VideoFrameRequestCallback = (_, frame) => {
          if (frame.mediaTime < 2.2) v.requestVideoFrameCallback(next);
          else {
            v.pause();
            resolve(Math.round(frame.mediaTime * 1000));
          }
        };
        v.requestVideoFrameCallback(next);
      });
      await v.play();
      return sample;
    });
    await markers.getByRole('button', { name: 'Lấy mốc đang xem cho Bắt đầu mở đầu' }).click();
    const value = await input.inputValue();
    expect(value).toMatch(/^00:0[2-9]\.\d{3}$/);
    const observed = Number(value.substring(3)) * 1000;
    expect(Math.abs(observed - shown)).toBeLessThanOrEqual(1);
    report({ markerPresentedMs: shown, capturedMs: observed, previewOpens: opens });
    await markers.getByLabel('Kết thúc mở đầu', { exact: true }).fill('00:12.000');
    await capture('M16-admin-markers');
    await markers.getByRole('button', { name: 'Lưu nháp mốc' }).press('Enter');
    await expect(markers.getByText(/Đã lưu nháp\./)).toBeVisible();
    await markers.getByRole('button', { name: 'Tải lại mốc' }).click();
    await expect(markers.getByText('Đã tải lại mốc.')).toBeVisible();
    await expect(input).toHaveValue(value);
    await markers.getByRole('button', { name: 'Bỏ nháp đã lưu' }).click();
    await markers.getByRole('button', { name: 'Đồng ý' }).press('Enter');
    await expect(markers.getByText(/Đã bỏ nháp\./)).toBeVisible();
    expect(opens).toBe(1);
    await input.fill('00:02.000');
    await markers.getByLabel('Kết thúc mở đầu', { exact: true }).fill('00:12.000');
    await markers.getByLabel('Bắt đầu kết phim', { exact: true }).fill('00:12.000');
    await markers.getByLabel('Kết thúc kết phim', { exact: true }).fill('00:15.500');
    await markers.getByRole('button', { name: 'Thêm chương' }).click();
    await markers.getByLabel('Mốc chương 1', { exact: true }).fill('00:04.125');
    await markers.getByLabel('Tên chương 1').fill('Chuyến tàu');
    await markers.getByRole('button', { name: 'Lưu nháp mốc' }).click();
    await markers.getByLabel(/Mình đã phát lại/).check();
    await markers.getByRole('button', { name: 'Xác nhận nháp mốc' }).click();
    await markers.getByRole('button', { name: 'Đồng ý' }).click();
    await expect(markers.getByText('Đã xác nhận mốc.')).toBeVisible();
    expect(opens).toBe(1);
    page.off('request', count);
  });
  await checkpoint('M6 orders, M4-B grid, synopsis and keyboard', async () => {
    await page.goto('/franchises/' + group);
    const release = page.getByRole('button', { name: strings.series.release, exact: true });
    const parts = page.locator('main ul a[href^="/titles/"]');
    await expect(parts.first()).toContainText('Chuyến tàu mùa hạ');
    await capture('M6-viewing');
    await release.press('Enter');
    await expect(parts.first()).toContainText('Sân ga cũ');
    await capture('M6-release');
    await parts.first().press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Sân ga cũ' })).toBeVisible();
    const actions = page.getByRole('button', { name: new RegExp(strings.library.more) });
    await actions.press('Enter');
    await expect(page.getByRole('button', { name: strings.library.clearTitle, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    await expect(page.getByRole('link', { name: /Chuyến tàu mùa hạ/ }).first()).toBeVisible();
    await capture('M5-movie');
    await page.locator('#phan-heading').getByRole('link', { name: /Chuyến tàu mùa hạ/ }).press('Enter');
    report({ seriesStep: 'M5 to series' });
    await expect(page.getByText(strings.series.counts(3, 2, 6))).toBeVisible();
    await page.getByRole('link', { name: strings.series.episodes, exact: true }).press('Enter');
    await expect(page.locator('#danh-sach-tap')).toBeFocused();
    report({ seriesStep: 'episode anchor' });
    await page.locator('#danh-sach-tap li').first().scrollIntoViewIfNeeded();
    // Detail discloses each synopsis independently. Watch still renders it inline.
    for (const id of [first, second]) {
      const row = page.locator('#danh-sach-tap li').filter({ has: page.locator('a[href="/watch/' + id + '"]') });
      const synopsis = row.getByText('Một chuyến đi xuyên Việt.', { exact: true });
      await expect(synopsis).toBeHidden();
      const toggle = row.locator('summary', { hasText: strings.admin.synopsis });
      await toggle.press('Enter');
      await expect(synopsis).toBeVisible();
      await toggle.press('Enter');
      await expect(synopsis).toBeHidden();
    }
    await expect(page.locator('a[href="/watch/' + third + '"]')).toHaveCount(0);
    await page.getByRole('button', { name: strings.library.watched, exact: true }).first().press('Enter');
    report({ seriesStep: 'mark first watched' });
    await expect(page.getByText(strings.series.progress(1, 2))).toBeVisible();
    await expect(page.getByRole('link', { name: /Tập tiếp theo · Tập 2/ })).toHaveAttribute('href', '/watch/' + second);
    await capture('M4B-title');
    await page.getByRole('link', { name: /Khởi hành/ }).press('Enter');
    await readyPaused();
    await expect(next).toBeVisible();
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 1');
    await expect(page.getByRole('link', { name: /Qua đèo/ })).toContainText(/0:1[89]/);
    const current = page.locator('li a[aria-current="page"][href="/watch/' + first + '"]');
    await expect(current).toContainText('✓');
    await expect.poll(async () => (await media(video)).ready).toBeGreaterThanOrEqual(3);
    await capture('M7-watch');
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByRole('link', { name: /Qua đèo/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await capture('M7-phone');
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await checkpoint('M05 exact seeks on authenticated HLS and manual end', async () => {
    const controls = page.locator('.vod-markers');
    const chapter = controls.getByRole('button', { name: /^Chương/ });
    await chapter.press('ArrowDown');
    await controls.getByRole('menuitemradio', { name: /Chuyến tàu/ }).press('Enter');
    const landed = async (target: number) => expect.poll(async () => video.evaluate((element, time) => {
      const media = element as HTMLVideoElement;
      return !media.seeking && media.paused && Math.abs(media.currentTime - time) < 0.002;
    }, target), { timeout: 15_000 }).toBe(true);
    await landed(4.125);
    const opening = controls.getByRole('button', { name: 'Bỏ qua mở đầu' });
    await expect(opening).toBeVisible();
    await capture('M05-skip');
    await opening.press('Enter');
    await landed(12);
    await capture('M05-ending');
    await controls.getByRole('button', { name: 'Bỏ qua kết phim' }).press('Enter');
    await landed(15.5);
    expect(await video.evaluate(v => (v as HTMLVideoElement).duration)).toBeGreaterThan(15.5);
    await video.evaluate(element => {
      const media = element as HTMLVideoElement;
      media.currentTime = media.duration;
    });
    const card = page.locator('.vod-end');
    await expect(card.getByRole('button', { name: 'Xem lại' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Hủy' })).toHaveCount(0);
    await capture('M05-manual');
    await page.waitForTimeout(3200);
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    await video.evaluate(element => {
      (element as HTMLVideoElement).currentTime = 1;
    });
    await landed(1);
    await expect(card).toHaveCount(0);
    report({ seriesStep: 'M05 paused at 4.125, 12, 15.5 and manual EOF without auto advance' });
  });
  await checkpoint('One fullscreen switch starts once in the same frame', async () => {
    const frame = await video.elementHandle();
    await video.evaluate(element => {
      element.setAttribute('data-plays', '0');
      element.addEventListener('play', () => {
        element.setAttribute('data-plays', String(Number(element.getAttribute('data-plays')) + 1));
      });
    });
    const player = page.locator('.vod-frame');
    await player.evaluate(root => root.requestFullscreen());
    // fullscreenchange moves the action out of the title portal after the browser promise can resolve.
    const fullscreenNext = player.getByRole('button', { name: /Tập tiếp theo · Tập 2/ });
    await expect(fullscreenNext).toBeVisible();
    await fullscreenNext.focus();
    await expect(fullscreenNext).toBeFocused();
    report({ seriesStep: 'fullscreen action focused' });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp('/watch/' + second + '$'));
    await expect.poll(async () => (await media(video)).seconds, { timeout: 22_000 }).toBeGreaterThan(1);
    expect(await frame!.evaluate(element => element === document.querySelector('video'))).toBe(true);
    await expect(video).toHaveAttribute('data-plays', '1');
    await expect(player.locator('.vod-markers')).toHaveCount(0);
    await capture('M05-no-markers');
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 2');
    await expect(page.getByText(strings.series.blocked, { exact: true })).toBeVisible();
    expect(await page.locator('.vod-frame').evaluate(root => root === document.fullscreenElement)).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
  });
  await checkpoint('Back returns to the paused first episode', async () => {
    await page.goBack();
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 1');
    await readyPaused();
  });
  await checkpoint('Forward returns to the paused second episode', async () => {
    await page.goForward();
    await expect(page).toHaveURL(new RegExp('/watch/' + second + '$'));
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 2');
    await readyPaused();
  });
  await checkpoint('Reload and direct episode selection stay paused', async () => {
    await page.reload();
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 2');
    await readyPaused();
    await page.getByRole('link', { name: /Khởi hành/ }).press('Enter');
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 1');
    await readyPaused();
  });
  await checkpoint('Deep link and Retry stay paused after a failed start', async () => {
    await page.goto('/watch/' + first);
    await readyPaused();
    const path = '**/api/v1/episodes/' + second + '/playback';
    await page.route(path, route => route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE' } }));
    await next.press('Enter');
    await expect(page).toHaveURL(new RegExp('/watch/' + second + '$'));
    const retry = page.getByRole('button', { name: strings.common.retry, exact: true });
    await expect(retry).toBeVisible({ timeout: 15_000 });
    await page.unroute(path);
    await retry.press('Enter');
    await readyPaused();
    await page.getByRole('link', { name: /Khởi hành/ }).press('Enter');
    await readyPaused();
  });
  await checkpoint('Episode one is ready after returning from Retry', async () => {
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 1');
    await expect(next).toBeVisible();
    await expect.poll(async () => (await media(video)).ready, { timeout: 22_000 }).toBeGreaterThanOrEqual(3);
    await readyPaused();
  });
  await checkpoint('Episode one reaches ended in video fullscreen', async () => {
    await video.evaluate(async element => {
      const media = element as HTMLVideoElement;
      await media.requestFullscreen();
      media.currentTime = media.duration - 1.5;
      await media.play();
    });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).ended),
      { timeout: 20_000 }).toBe(true);
  });
  await checkpoint('Video fullscreen holds Auto Next until the end card can be seen', async () => {
    await page.waitForTimeout(3300);
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    expect(await video.evaluate(element => document.fullscreenElement === element)).toBe(true);
    // This document was reloaded after the earlier manual switch. Count only starts after episode one ended.
    await video.evaluate(element => {
      element.setAttribute('data-successor-plays', '0');
      element.addEventListener('play', () => {
        element.setAttribute('data-successor-plays', String(Number(element.getAttribute('data-successor-plays')) + 1));
      });
    });
    await page.evaluate(() => document.exitFullscreen());
  });
  await checkpoint('Visible end card counts down without input', async () => {
    const card = page.locator('.vod-end');
    await expect(card.getByRole('button', { name: 'Hủy' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tự động phát tập tiếp theo' }))
      .toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(2000);
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
  });
  await checkpoint('Episode two starts once and advances beyond resume after ended', async () => {
    await expect(page).toHaveURL(new RegExp('/watch/' + second + '$'), { timeout: 10_000 });
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 2');
    await expect.poll(async () => (await media(video)).paused, { timeout: 22_000 }).toBe(false);
    const resumed = (await media(video)).seconds;
    await expect.poll(async () => {
      const sample = await media(video);
      return !sample.paused && sample.seconds > resumed + 0.5;
    }, { timeout: 10_000 }).toBe(true);
    await expect(video).toHaveAttribute('data-successor-plays', '1');
    report({ seriesStep: custom ? 'D10 ended and automatic start' : 'D8 native fullscreen ended and automatic start',
      successorPlays: 1, resumed, advancedTo: (await media(video)).seconds });
  });
  await checkpoint('Back after ended returns to the paused first episode', async () => {
    await page.goBack();
    await expect(labelledPlayer).toHaveAccessibleName('Chuyến tàu mùa hạ · Tập 1');
    await readyPaused();
  });
  await checkpoint('Reordered unready successor blocks a stale switch', async () => {
    await expect(next).toBeVisible();
    const authorization = page.waitForRequest(r => r.url().endsWith('/episodes/' + first + '/playback'));
    await page.reload();
    const header = await (await authorization).headerValue('authorization');
    await readyPaused();
    if (!header) throw new Error('Missing fixture session');
    const episodesPath = '/api/v1/admin/titles/' + title + '/episodes';
    const snapshot = await page.request.get(episodesPath, { headers: { authorization: header } });
    expect(snapshot.status()).toBe(200);
    const { orderVersion } = await snapshot.json();
    const response = await page.request.put(episodesPath + '/order', {
      headers: { authorization: header }, data: { ids: [first, third, second], expectedVersion: orderVersion }
    });
    expect(response.status()).toBe(204);
    await next.press('Enter');
    await expect(page.getByText(strings.series.blocked, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp('/watch/' + first + '$'));
    await expect(next).toHaveCount(0);
  });
  report({ series: 'published, orders, keyboard, responsive, fullscreen, single start, history, deep link and retry paused, blocked reorder' });
});
