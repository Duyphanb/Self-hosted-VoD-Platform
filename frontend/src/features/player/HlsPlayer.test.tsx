import { controls as c } from '../../strings/playerControls';
import { preferenceKey, readPreferences, writePreference } from './preferences';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { jsonResponse } from '../../test/http';
import { vietnameseStrings as strings } from '../../strings/vi';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  XhrLoader,
  type Loader,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext
} from 'hls.js';
import { type PropsWithChildren, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../lib/api/client';
import type { UserProfile } from '../../lib/api/types';
import { installCookieSession } from '../../test/cookieSession';
import { FakeHls } from '../../test/fakeHls';
import { FakeLoaderXhr } from '../../test/fakeLoaderXhr';
import { AuthProvider, useAuth } from '../auth/AuthContext';
import * as authApi from '../auth/authApi';
import { createAuthSession } from '../auth/authStorage';
import { progressKeys } from '../progress/continueWatchingQueries';
import { waitForClosingPlayerSaves } from './closingPlayerSaves';
import { movieKeys } from '../movies/moviesApi';
import { PlayerFrame } from './PlayerFrame';
import { HlsPlayer } from './HlsPlayer';
import type { PlaybackInfo } from './playbackApi';

vi.mock('hls.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hls.js')>();
  const { FakeHls: Fake } = await import('../../test/fakeHls');
  Fake.adopt(actual.default);
  return { ...actual, default: Fake };
});

const MOVIE_ID = '0b9a7c55-6f0e-4b3a-9d1c-2e4f6a8b0c1d';
const ASSET_ID = '5f1e2d3c-4b5a-4968-8776-655443322110';
const NEW_ASSET_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const THIRD_ASSET_ID = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
const MANIFEST_URL = `/hls/video-assets/${ASSET_ID}/master.m3u8`;
const NEW_MANIFEST_URL = `/hls/video-assets/${NEW_ASSET_ID}/master.m3u8`;
const SEGMENT_URL = `${window.location.origin}/hls/video-assets/${ASSET_ID}/segments/seg_00003.ts`;
const TITLE = 'Big Buck Bunny';
const ALICE: UserProfile = { id: 'alice-id', email: 'alice@example.com', displayName: 'Alice', roles: ['ROLE_USER'] };
const BOB: UserProfile = { id: 'bob-id', email: 'bob@example.com', displayName: 'Bob', roles: ['ROLE_USER'] };

const fetchMock = vi.fn<typeof fetch>();

describe('HlsPlayer', () => {
  beforeEach(() => {
    FakeHls.reset();
    FakeLoaderXhr.reset();
    vi.stubGlobal('XMLHttpRequest', FakeLoaderXhr);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => jsonResponse(progressResponse()));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe.each(['native', 'custom'])('Auto Next at the end of a series episode in %s', controlsMode => {
    const successor = { episodeId: NEW_ASSET_ID, displayLabel: '2' };
    const info = playbackInfo({ nextEpisode: successor });
    const button = (name: string) => screen.getByRole('button', { name });
    const location = () => screen.getByTestId('visit').textContent;

    beforeEach(() => {
      localStorage.removeItem(preferenceKey);
      vi.stubEnv('VITE_PLAYER_CONTROLS', controlsMode);
    });

    afterEach(() => {
      localStorage.removeItem(preferenceKey);
      Reflect.deleteProperty(document, 'pictureInPictureElement');
      Reflect.deleteProperty(document, 'fullscreenElement');
      Reflect.deleteProperty(document, 'visibilityState');
    });

    async function run() {
      const result = await renderPlayer({ start: false, playbackInfo: info });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      startPlaying(result.video, 540);
      return result;
    }

    async function end(video: HTMLVideoElement) {
      setPlayback(video, { time: 600, paused: true, ended: true });
      fireEvent.ended(video);
      await settle();
    }

    async function elapse(ms: number) {
      act(() => vi.advanceTimersByTime(ms));
      await settle();
    }

    async function pendingCheck(video: HTMLVideoElement) {
      await end(video);
      const read = deferredResponse();
      fetchMock.mockReturnValueOnce(read.promise);
      await elapse(3000);
      const signal = fetchMock.mock.calls.at(-1)![1]!.signal!;
      expect(signal.aborted).toBe(false);
      return { read, signal };
    }

    const marked = playbackInfo({ nextEpisode: successor, markerRevision: '4', markers: {
      revision: '4', opening: { startMs: 1001, endMs: 2001 }, ending: { startMs: 500000, endMs: 575000 },
      chapters: [{ timeMs: 0, label: 'Khởi hành' }, { timeMs: 590125, label: 'Cuối đường' }]
    } });

    it.each([true, false])('rechecks the exact post-credit target without changing paused=%s or rate', async paused => {
      const { video } = await renderPlayer({ start: false, playbackInfo: marked });
      startPlaying(video, 540);
      setPlayback(video, { time: 540, paused });
      video.playbackRate = 1.5;
      fetchMock.mockResolvedValueOnce(jsonResponse(marked));
      const skip = button('Bỏ qua kết phim');
      skip.focus();
      fireEvent.click(skip);
      await settle();
      expect(video.currentTime).toBe(575);
      expect(video.paused).toBe(paused);
      expect(video.playbackRate).toBe(1.5);
      expect(progressSaves()).toEqual([]);
      fireEvent.seeked(video);
      expect(screen.queryByText('Bỏ qua kết phim')).toBeNull();
      expect(video.parentElement).toHaveFocus();
      expect(FakeHls.instances).toHaveLength(1);
      expect(location()).toBe('/');
    });

    it('uses [start,end), a flat chapter menu and an explicit millisecond seek', async () => {
      const { video } = await renderPlayer({ playbackInfo: marked });
      startPlaying(video, 0);
      for (const [time, visible] of [[1, false], [1.001, true], [1.002, true], [2, true],
        [2.001, false], [2.002, false]] as const) {
        setPlayback(video, { time });
        fireEvent.timeUpdate(video);
        expect(!!screen.queryByText('Bỏ qua mở đầu')).toBe(visible);
      }
      const trigger = screen.getByRole('button', { name: /Chương.*Khởi hành/ });
      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      expect(screen.getByRole('menuitemradio', { name: /Cuối đường/ })).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(trigger).toHaveFocus();
      fireEvent.click(trigger);
      fetchMock.mockResolvedValueOnce(jsonResponse(marked));
      fireEvent.click(screen.getByRole('menuitemradio', { name: /Cuối đường/ }));
      await settle();
      expect(video.currentTime).toBe(590.125);
      expect(trigger).toHaveFocus();
    });

    it.each(['revision', 'activation', 'history', 'attempt', 'seek', 'expired', 'denied', 'newer'])(
      'drops a pending skip on %s', async reason => {
        const { video } = await renderPlayer({ start: false, playbackInfo: marked });
        startPlaying(video, 540);
        const pending = deferredResponse();
        fetchMock.mockReturnValueOnce(pending.promise);
        fireEvent.click(button('Bỏ qua kết phim'));
        const fresh = { ...marked };
        if (reason === 'revision') {
          fresh.markerRevision = '5';
          fresh.markers = { chapters: [], revision: '5' };
        }
        if (reason === 'activation') fresh.activationGeneration = '3';
        if (reason === 'history') fresh.progressGeneration = 1;
        if (reason === 'attempt') fresh.attempt = '2';
        if (reason === 'seek') fireEvent.seeking(video);
        if (reason === 'expired') setPlayback(video, { time: 575.001 });
        if (reason === 'newer') {
          fetchMock.mockResolvedValueOnce(jsonResponse(marked));
          fireEvent.click(screen.getByRole('button', { name: /Chương/ }));
          fireEvent.click(screen.getByRole('menuitemradio', { name: /Khởi hành/ }));
          await settle();
        }
        pending.resolve(reason === 'denied' ? jsonResponse(apiError(403, 'FORBIDDEN'), 403) : jsonResponse(fresh));
        await settle();
        expect(video.currentTime).toBe(reason === 'expired' ? 575.001 : reason === 'newer' ? 0 : 540);
        if (!['seek', 'expired', 'newer'].includes(reason)) expect(screen.queryByText('Bỏ qua kết phim')).toBeNull();
        expect(FakeHls.instances).toHaveLength(1);
      });

    it.each(['activation', 'history', 'denied'])('prevents a later countdown after focus detects %s', async why => {
      const { video } = await renderPlayer({ start: false, playbackInfo: marked });
      startPlaying(video, 540);
      const stale = why === 'activation' ? { activationGeneration: '3' } : { progressGeneration: 4 };
      fetchMock.mockResolvedValueOnce(why === 'denied' ? jsonResponse(apiError(403, 'FORBIDDEN'), 403)
        : jsonResponse({ ...marked, ...stale }));
      fireEvent(window, new Event('focus'));
      await settle();
      expect(screen.queryByText(c.ending)).toBeNull();
      await end(video);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(location()).toBe('/');
    });

    it('retires an in-flight skip when a visible window regains focus', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: marked });
      startPlaying(video, 540);
      const pending = deferredResponse();
      fetchMock.mockReturnValueOnce(pending.promise);
      fireEvent.click(button(c.ending));
      const action = fetchMock.mock.calls.at(-1)![1]!.signal!;
      fetchMock.mockResolvedValueOnce(jsonResponse({ ...marked, markerRevision: '5',
        markers: { revision: '5', chapters: [] } }));
      fireEvent(window, new Event('focus'));
      pending.resolve(jsonResponse(marked));
      await settle();
      expect(video.currentTime).toBe(540);
      expect(action.aborted).toBe(true);
      expect(screen.queryByText(c.ending)).toBeNull();
    });

    it('checks marker actions in the visible Document PiP window and retires them on return', async () => {
      vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
      });
      const frame = document.createElement('iframe');
      document.body.append(frame);
      const child = frame.contentWindow!;
      child.document.body.style.setProperty('--vod-pip-ready', '1');
      Object.defineProperty(child.document, 'visibilityState', { value: 'visible', configurable: true });
      vi.spyOn(child, 'close').mockImplementation(() => {});
      vi.stubGlobal('documentPictureInPicture', { requestWindow: vi.fn().mockResolvedValue(child) });
      const text = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nFirst\n\n';
      const path = '/video-assets/' + ASSET_ID + '/subtitles/7/' + NEW_ASSET_ID;
      const tracks = [{ id: NEW_ASSET_ID, forced: false, path, byteLength: text.length }];
      const fresh = { ...marked, vietsubMode: 'SIDECAR', vietsubRevision: '7',
        subtitles: [{ ...tracks[0], language: 'vi', label: 'Tiếng Việt', default: true }] };
      fetchMock.mockResolvedValueOnce(new Response(text, {
        headers: { 'Content-Type': 'text/vtt', 'Content-Length': String(text.length) }
      }));
      const { video, unmount } = await renderPlayer({
        playbackInfo: { ...marked, vietsub: { mode: 'SIDECAR', revision: '7', tracks } }
      });
      try {
        startPlaying(video, 540);
        await settle();
        fireEvent.click(button(c.pip));
        await settle();
        expect(video.ownerDocument).toBe(child.document);
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        const pip = within(child.document.body);
        fetchMock.mockResolvedValueOnce(jsonResponse(fresh));
        fireEvent.click(pip.getByRole('button', { name: c.ending }));
        await settle();
        expect(video.currentTime).toBe(575);
        const pending = deferredResponse();
        fetchMock.mockReturnValueOnce(pending.promise);
        fireEvent.click(pip.getByRole('button', { name: /Chương/ }));
        fireEvent.click(pip.getByRole('menuitemradio', { name: /Khởi hành/ }));
        const action = fetchMock.mock.calls.at(-1)![1]!.signal!;
        act(() => {
          child.dispatchEvent(new Event('pagehide'));
        });
        pending.resolve(jsonResponse(fresh));
        await settle();
        expect(action.aborted).toBe(true);
        expect(video.ownerDocument).toBe(document);
        expect(video.currentTime).toBe(575);
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        fetchMock.mockResolvedValueOnce(jsonResponse({ ...fresh, markerRevision: '5',
          markers: { revision: '5', chapters: [] } }));
        fireEvent(window, new Event('focus'));
        await settle();
        expect(screen.queryByRole('button', { name: /Chương/ })).toBeNull();
      } finally {
        unmount();
        frame.remove();
      }
    });

    it('withdraws a countdown and all actions after a confirmed empty set on return', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: marked });
      startPlaying(video, 540);
      await end(video);
      expect(button(c.now)).toBeVisible();
      fetchMock.mockResolvedValueOnce(jsonResponse({ ...marked, markerRevision: '5',
        markers: { revision: '5', chapters: [] } }));
      fireEvent(window, new Event('focus'));
      await settle();
      expect(screen.queryByText(c.now)).toBeNull();
      expect(screen.queryByRole('button', { name: /Chương/ })).toBeNull();
      expect(FakeHls.instances).toHaveLength(1);
    });

    it.each([true, false])('skips an ending to EOF without playing or finishing on click, paused=%s', async paused => {
      const eof = { ...marked, markers: { revision: '4', chapters: [], ending: { startMs: 500000, endMs: 600000 } } };
      const { video } = await renderPlayer({ start: false, playbackInfo: eof });
      const play = vi.spyOn(video, 'play');
      Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
      startPlaying(video, 505);
      setPlayback(video, { time: 505, paused });
      fetchMock.mockResolvedValueOnce(jsonResponse(eof));
      fireEvent.click(button('Bỏ qua kết phim'));
      await settle();
      expect(video.currentTime).toBe(600);
      expect(progressSaves()).toEqual([]);
      fireEvent.seeking(video);
      fireEvent.seeked(video);
      expect(button(c.replay)).toBeVisible();
      expect(button(strings.series.next)).toBeVisible();
      await end(video);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(play).not.toHaveBeenCalled();
    });

    it('drops the countdown on a new public revision during the successor check', async () => {
      const { video } = await run();
      const { read } = await pendingCheck(video);
      read.resolve(jsonResponse(marked));
      await settle();
      expect(location()).toBe('/');
      expect(button(strings.series.next)).toBeVisible();
    });

    it.each([true, false])('shows manual actions after seeking to EOF from pause=%s', async paused => {
      const { video } = await run();
      Object.defineProperty(video, 'duration', { configurable: true, value: 600 });
      setPlayback(video, { time: 600, paused });
      fireEvent.seeking(video);
      fireEvent.seeked(video);
      await settle();
      expect(button(strings.series.next)).toBeVisible();
      expect(progressSaves()).not.toContainEqual(save(600, true));
      await end(video);
      await end(video);
      await elapse(4000);
      expect(progressSaves().filter(value => (value as ReturnType<typeof save>).finished))
        .toEqual([save(600, true)]);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(location()).toBe('/');
    });

    it('does not complete a run that never played or start a countdown on its last frame', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: info });
      fireEvent.canPlay(video);
      fireEvent.seeking(video);
      await end(video);
      expect(progressSaves()).toHaveLength(0);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(button(strings.series.next)).toBeVisible();
    });

    it('requires forward playback after the last seek and allows replay', async () => {
      const { video } = await run();
      fireEvent.seeking(video);
      await end(video);
      expect(screen.queryByText(c.now)).toBeNull();
      fireEvent.seeking(video);
      setPlayback(video, { time: 598 });
      fireEvent.seeked(video);
      fireEvent.playing(video);
      setPlayback(video, { time: 599 });
      fireEvent.timeUpdate(video);
      await end(video);
      expect(button(c.now)).toBeVisible();
    });

    it('waits past 90%, saves first and checks once at 3 seconds even with a simultaneous play-now click', async () => {
      const { video } = await run();
      fireEvent.seeked(video);
      await elapse(4000);
      expect(screen.queryByText(c.now)).toBeNull();
      setPlayback(video, { time: 595 });
      fireEvent.timeUpdate(video);
      await end(video);
      expect(progressSaves().at(-1)).toEqual(save(600, true));
      expect(screen.getByRole('status')).toHaveTextContent(c.countdown('2'));
      const saves = fetchMock.mock.calls.length;
      await elapse(2999);
      expect(screen.getByText('1')).toBeVisible();
      expect(fetchMock).toHaveBeenCalledTimes(saves);
      const read = deferredResponse();
      fetchMock.mockReturnValueOnce(read.promise);
      await elapse(1);
      fireEvent.click(button(c.now));
      expect(fetchMock).toHaveBeenCalledTimes(saves + 1);
      read.resolve(jsonResponse(info));
      await settle();
      expect(location()).toBe('/watch/' + successor.episodeId);
    });

    it('automatically requests the next episode at three seconds without a play-now click', async () => {
      const { video } = await run();
      await end(video);
      const saves = fetchMock.mock.calls.length;
      fetchMock.mockResolvedValueOnce(jsonResponse(info));
      await elapse(2999);
      expect(fetchMock).toHaveBeenCalledTimes(saves);
      expect(location()).toBe('/');
      await elapse(1);
      expect(fetchMock).toHaveBeenCalledTimes(saves + 1);
      expect(location()).toBe('/watch/' + successor.episodeId);
    });

    it('keeps a cancelled end manual and applies preference changes to future ends', async () => {
      const { video } = await run();
      await end(video);
      fireEvent.click(button(c.cancel));
      expect(screen.getByText(c.cancelled)).toBeVisible();
      const toggle = button(controlsMode === 'custom' ? c.future : c.autoNext);
      fireEvent.click(toggle);
      expect(screen.getByText(c.disabled)).toBeVisible();
      fireEvent.click(toggle);
      await elapse(3100);
      expect(location()).toBe('/');
      expect(screen.queryByText(c.cancel)).toBeNull();
    });

    it('starts countdown and persists the toggle per viewer', async () => {
      const { video } = await run();
      await end(video);
      await elapse(2999);
      expect(button(c.cancel)).toBeVisible();
      fireEvent.click(button(c.autoNext));
      expect(button(c.autoNext)).toHaveAttribute('aria-pressed', 'false');
      expect(readPreferences(ALICE.id).autoNext).toBe(false);
      expect(readPreferences(BOB.id).autoNext).toBe(true);
      expect(button(strings.series.next)).toBeVisible();
    });

    it.each(['hidden', 'pip', 'fullscreen', 'webkit'])('restarts from three after %s, including pending', async kind => {
      const { video } = await run();
      function hide(hidden: boolean) {
        if (kind === 'webkit') {
          Object.defineProperty(video, 'webkitDisplayingFullscreen', { configurable: true, value: hidden });
          fireEvent(video, new Event(hidden ? 'webkitbeginfullscreen' : 'webkitendfullscreen'));
        } else if (kind === 'hidden') {
          if (!hidden) fetchMock.mockResolvedValueOnce(jsonResponse(info));
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
          fireEvent(document, new Event('visibilitychange'));
        } else if (kind === 'pip') {
          Object.defineProperty(document, 'pictureInPictureElement', { configurable: true, value: hidden ? video : null });
          fireEvent(video, new Event(hidden ? 'enterpictureinpicture' : 'leavepictureinpicture'));
        } else {
          Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: hidden ? video : null });
          fireEvent(document, new Event('fullscreenchange'));
        }
      }
      hide(true);
      await end(video);
      await elapse(4000);
      hide(false);
      await elapse(2500);
      hide(true);
      hide(false);
      await elapse(2999);
      // Each return revalidates navigation. No D9 switch may run before the full three seconds.
      const reads = fetchMock.mock.calls.filter(([, init]) => init?.method !== 'PUT');
      expect(reads).toHaveLength(kind === 'hidden' ? 2 : 0);
      const stale = deferredResponse();
      fetchMock.mockReturnValueOnce(stale.promise);
      await elapse(1);
      const signal = fetchMock.mock.calls.at(-1)![1]!.signal!;
      hide(true);
      expect(signal.aborted).toBe(true);
      stale.resolve(jsonResponse(info));
      await settle();
      expect(location()).toBe('/');
      hide(false);
      fetchMock.mockResolvedValueOnce(jsonResponse(info));
      await elapse(3000);
      expect(location()).toBe('/watch/' + successor.episodeId);
    });

    it.each(['timer', 'button'])('retires on focus and permits a fresh switch by %s', async trigger => {
      const { video } = await run();
      const { read, signal } = await pendingCheck(video);
      act(() => button(c.now).focus());
      expect(signal.aborted).toBe(true);
      await elapse(5000);
      expect(screen.getByText('3')).toBeVisible();
      read.resolve(jsonResponse(info));
      await settle();
      expect(location()).toBe('/');
      fetchMock.mockResolvedValueOnce(jsonResponse(info));
      if (trigger === 'button') fireEvent.click(button(c.now));
      else {
        act(() => video.parentElement!.focus());
        await elapse(2999);
        expect(location()).toBe('/');
        await elapse(1);
      }
      await settle();
      expect(location()).toBe('/watch/' + successor.episodeId);
    });

    it.each(['escape', 'cancel'])('cancels once while held via %s and restores focus', async method => {
      const { video } = await run();
      await end(video);
      const cancel = button(c.cancel);
      act(() => cancel.focus());
      if (method === 'escape') fireEvent.keyDown(cancel, { key: 'Escape' });
      else fireEvent.click(cancel);
      expect(button(strings.series.next)).toHaveFocus();
      video.parentElement!.focus();
      await elapse(5000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(readPreferences(ALICE.id).autoNext).toBe(true);
      fireEvent.play(video);
      await end(video);
      expect(button(c.now)).toBeVisible();
    });

    it('guards Escape during the timer and request', async () => {
      const { video } = await run();
      const root = video.parentElement!;
      await end(video);
      root.focus();
      fireEvent.keyDown(root, { key: 'Escape', shiftKey: true });
      expect(button(c.now)).toBeVisible();
      fireEvent.keyDown(root, { key: 'Escape' });
      expect(button(strings.series.next)).toBeVisible();
      fireEvent.play(video);
      const { read, signal } = await pendingCheck(video);
      fireEvent.keyDown(root, { key: 'Escape' });
      expect(signal.aborted).toBe(true);
      read.resolve(jsonResponse(info));
      await settle();
      expect(location()).toBe('/');
    });

    it.each(['seeking', 'play', 'pagehide', 'storage', 'fatal', 'logout', 'unmount'])(
      'aborts the request on %s and ignores its late answer', async event => {
        const { video, unmount } = await run();
        const { read, signal } = await pendingCheck(video);
        if (event === 'storage') {
          writePreference(ALICE.id, 'autoNext', false);
          fireEvent(window, new StorageEvent('storage', { key: preferenceKey }));
        } else if (event === 'logout') {
          vi.spyOn(authApi, 'logout').mockResolvedValue(undefined);
          fireEvent.click(button(strings.auth.signOut));
        } else if (event === 'fatal') emitError(fatalNetworkError(SEGMENT_URL, 503));
        else if (event === 'unmount') unmount();
        else fireEvent(event === 'pagehide' ? window : video, new Event(event));
        await settle();
        expect(signal.aborted).toBe(true);
        read.resolve(jsonResponse(info));
        await settle();
        if (event !== 'unmount') expect(location()).toBe('/');
      }
    );

    it.each(['continue', 'stop', 'finale', 'wheel', 'pointerdown', 'keydown', 'click'])(
      'counts only uninterrupted switches and handles %s at episode four', async action => {
        const ids = [MOVIE_ID, ASSET_ID, NEW_ASSET_ID, THIRD_ASSET_ID, 'eb8f1123-acd7-4890-9f10-a210cd9a70ed'];
        function episode(index: number) {
          const last = index === 4 || (action === 'finale' && index === 3);
          return playbackInfo({
            episodeId: ids[index],
            nextEpisode: last ? null : { episodeId: ids[index + 1], displayLabel: String(index + 2) }
          });
        }
        function Visit() {
          const path = useLocation().pathname;
          const index = ids.indexOf(path.slice(7));
          const data = episode(index);
          return <HlsPlayer key={data.episodeId} episodeId={data.episodeId} title={TITLE} playbackInfo={data}
            reloadPlaybackInfo={async () => data} pendingStartRef={{ current: false }} />;
        }
        installCookieSession(createAuthSession(authResponse(ALICE, 'alice-token-1')), window.localStorage);
        render(<QueryClientProvider client={new QueryClient()}>
          <AuthProvider redirectToLogin={() => undefined}>
            <MountedOnceSignedIn>
              <MemoryRouter initialEntries={['/watch/' + MOVIE_ID]}>
                <VisitPath />
                <PlayerFrame series title={TITLE} userId={ALICE.id}><Visit /></PlayerFrame>
              </MemoryRouter>
            </MountedOnceSignedIn>
          </AuthProvider>
        </QueryClientProvider>);
        await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
        const video = FakeHls.latest().media!;
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        for (let index = 0; index < 3; index++) {
          startPlaying(video, 545);
          await end(video);
          fetchMock.mockResolvedValueOnce(jsonResponse(episode(index)));
          await elapse(3000);
          expect(location()).toBe('/watch/' + ids[index + 1]);
          expect(FakeHls.latest().media).toBe(video);
          expect(FakeHls.instances.filter(run => !run.destroyed)).toHaveLength(1);
        }
        startPlaying(video, 545);
        fireEvent.pointerMove(document.body);
        const interrupted = ['wheel', 'pointerdown', 'keydown', 'click'].includes(action);
        if (interrupted) fireEvent(document.body, new Event(action, { bubbles: true }));
        const saves = progressSaves().length;
        await end(video);
        expect(progressSaves()).toHaveLength(saves + 1);
        if (interrupted) {
          expect(button(c.now)).toBeVisible();
          return;
        }
        await elapse(5000);
        expect(location()).toBe('/watch/' + ids[3]);
        expect(progressSaves()).toHaveLength(saves + 1);
        if (action === 'finale') {
          expect(screen.getByText(strings.series.latest)).toBeVisible();
          expect(screen.queryByText(c.watching)).toBeNull();
          return;
        }
        expect(screen.getByRole('status')).toHaveTextContent(c.watching);
        expect(within(screen.getByRole('group', { name: strings.series.next })).getByText(c.watching)).toBeVisible();
        if (action === 'stop') {
          act(() => button(c.stop).focus());
          fireEvent.click(button(c.stop));
          expect(button(strings.series.next)).toHaveFocus();
        } else {
          fetchMock.mockResolvedValueOnce(jsonResponse(episode(3)));
          fireEvent.click(button(c.continue));
          await settle();
          expect(location()).toBe('/watch/' + ids[4]);
        }
      }
    );

    it('does not restart the cancelled timer when another tab turns Auto Next back on', async () => {
      const { video } = await run();
      await end(video);
      await elapse(2100);
      for (const enabled of [false, true]) {
        writePreference(ALICE.id, 'autoNext', enabled);
        fireEvent(window, new StorageEvent('storage', { key: preferenceKey }));
      }
      await elapse(5000);
      expect(button(strings.series.next)).toBeVisible();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each(['timer', 'recheck'])('honors queued cross-tab off/on during the %s', async stage => {
      const { video } = await run();
      const pending = stage === 'recheck' ? await pendingCheck(video) : undefined;
      if (!pending) await end(video);

      // Both writes finish in another tab before either event reaches this player.
      const events = [false, true].map(enabled => {
        writePreference(ALICE.id, 'autoNext', enabled);
        return new StorageEvent('storage', { key: preferenceKey, newValue: localStorage.getItem(preferenceKey) });
      });
      for (const event of events) fireEvent(window, event);
      if (pending) {
        expect(pending.signal.aborted).toBe(true);
        pending.read.resolve(jsonResponse(info));
      }
      await elapse(5000);
      expect(location()).toBe('/');
      expect(fetchMock).toHaveBeenCalledTimes(pending ? 2 : 1);
      expect(button(strings.series.next)).toBeVisible();
      fireEvent.play(video);
      await end(video);
      expect(button(c.now)).toBeVisible();
    });

    it('ignores malformed and other viewers’ storage snapshots during the countdown', async () => {
      const { video } = await run();
      await end(video);
      writePreference(BOB.id, 'autoNext', false);
      for (const newValue of ['{', localStorage.getItem(preferenceKey)]) {
        fireEvent(window, new StorageEvent('storage', { key: preferenceKey, newValue }));
      }
      expect(button(c.now)).toBeVisible();
    });

    it('keeps an unsuccessful automatic check manual until a viewer retries', async () => {
      const { video } = await run();
      const { read } = await pendingCheck(video);
      read.resolve(jsonResponse({ code: 'SERVICE_UNAVAILABLE', status: 503 }, 503));
      await settle();
      await elapse(5000);
      expect(location()).toBe('/');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mockResolvedValueOnce(jsonResponse(info));
      fireEvent.click(button(strings.common.retry));
      await settle();
      expect(location()).toBe('/watch/' + successor.episodeId);
    });

    it('drops the countdown on sign-out', async () => {
      const { video } = await run();
      await end(video);
      vi.spyOn(authApi, 'logout').mockResolvedValue(undefined);
      fireEvent.click(button(strings.auth.signOut));
      await settle();
      await elapse(4000);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['fatal', 'card'], ['fatal', 'outside'], ['replacement', 'card'], ['replacement', 'outside']
    ])('preserves keyboard focus on %s with focus in %s', async (reason, target) => {
      const { video } = await renderPlayer({ start: false, playbackInfo: info,
        reloadPlaybackInfo: async () => playbackInfo({ nextEpisode: successor, videoAssetId: THIRD_ASSET_ID }) });
      startPlaying(video, 595);
      const saveRequest = deferredResponse();
      fetchMock.mockReturnValueOnce(saveRequest.promise);
      await end(video);
      const outside = button('Sign in Bob');
      act(() => button(c.cancel).focus());
      if (target === 'outside') act(() => outside.focus());
      if (reason === 'fatal') {
        emitError(fatalNetworkError(SEGMENT_URL, 503));
        saveRequest.resolve(jsonResponse(progressResponse()));
      } else {
        saveRequest.resolve(jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      }
      await settle();
      expect(screen.queryByText(c.cancel)).toBeNull();
      expect(target === 'card' ? video.parentElement : outside).toHaveFocus();
    });

    it('retires the old run when its finished save receives an asset 409', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: info,
        reloadPlaybackInfo: async () => playbackInfo({ nextEpisode: successor, videoAssetId: THIRD_ASSET_ID }) });
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      startPlaying(video, 595);
      fetchMock.mockResolvedValueOnce(jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      await end(video);
      await elapse(4000);
      expect(FakeHls.instances).toHaveLength(2);
      expect(screen.queryByText(c.now)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      playbackInfo({ videoAssetId: THIRD_ASSET_ID, nextEpisode: successor }),
      playbackInfo({ titleId: THIRD_ASSET_ID, nextEpisode: successor }),
      playbackInfo({ nextEpisode: { episodeId: THIRD_ASSET_ID, displayLabel: '3' } }),
      playbackInfo({ nextEpisodeUnavailable: true })
    ])('refuses a changed asset, title or successor %#', async fresh => {
      const { video } = await run();
      const { read } = await pendingCheck(video);
      read.resolve(jsonResponse(fresh));
      await settle();
      await elapse(6000);
      expect(location()).toBe('/');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(c.now)).toBeNull();
    });
  });

  describe('series manual navigation', () => {
    const successor = { episodeId: NEW_ASSET_ID, displayLabel: '2' };

    it('destroys the old HLS run before attaching its successor to the same frame', async () => {
      function Visit() {
        const switched = useLocation().pathname.endsWith(successor.episodeId);
        const info = switched ? playbackInfo({ videoAssetId: THIRD_ASSET_ID, episodeId: successor.episodeId })
          : playbackInfo({ nextEpisode: successor });
        return <HlsPlayer key={info.episodeId} episodeId={info.episodeId} title={TITLE} playbackInfo={info}
          reloadPlaybackInfo={async () => info} pendingStartRef={{ current: false }} />;
      }
      const active: number[] = [];
      const attach = FakeHls.prototype.attachMedia;
      vi.spyOn(FakeHls.prototype, 'attachMedia').mockImplementation(function (this: FakeHls, media) {
        active.push(FakeHls.instances.filter(run => !run.destroyed).length);
        attach.call(this, media);
      });
      installCookieSession(createAuthSession(authResponse(ALICE, 'alice-token-1')), window.localStorage);
      render(<QueryClientProvider client={new QueryClient()}>
        <AuthProvider redirectToLogin={() => undefined}>
          <MountedOnceSignedIn>
            <MemoryRouter><PlayerFrame title={TITLE} userId={ALICE.id}><Visit /></PlayerFrame></MemoryRouter>
          </MountedOnceSignedIn>
        </AuthProvider>
      </QueryClientProvider>);
      await waitFor(() => expect(active).toEqual([1]));
      const video = FakeHls.latest().media!;
      fireEvent.canPlay(video);
      fetchMock.mockResolvedValueOnce(jsonResponse(playbackInfo({ nextEpisode: successor })));
      fireEvent.click(screen.getByRole('button', { name: /Tập tiếp theo/ }));
      await waitFor(() => expect(active).toEqual([1, 1]));
      expect(FakeHls.latest().media).toBe(video);
    });

    it('refreshes the Library count, Detail and Home after a sub-second playback save', async () => {
      const { video, queryClient } = await renderPlayer({ start: false });
      const keys = [['library', 'library', '/me/library'], movieKeys.detail(MOVIE_ID),
        [...progressKeys.continueWatching(), true]];
      for (const key of keys) queryClient.setQueryData(key, []);
      fireEvent.pause(video);
      expect(progressSaves()).toEqual([]);
      startPlaying(video, 0.7);
      fireEvent.pause(video);
      await settle();
      expect(progressSaves()).toEqual([save(0)]);
      for (const key of keys) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    });

    it('invalidates the open title episode list after saving', async () => {
      const { video, queryClient } = await renderPlayer({ start: false });
      const key = movieKeys.episodes(MOVIE_ID);
      queryClient.setQueryData(key, []);
      startPlaying(video, 45);
      fireEvent.pause(video);
      await waitFor(() => expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true));
    });

    it('drops an unused grant on a fatal error and keeps Retry paused', async () => {
      const { video } = await renderPlayer({ start: true });
      const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
      emitError(fatalNetworkError(SEGMENT_URL, 503));
      fireEvent.click(within(await findPlayerAlert()).getByRole('button', { name: strings.common.retry }));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      fireEvent.canPlay(video);
      expect(play).not.toHaveBeenCalled();
    });

    it('offers a manual play button after one rejected start, even with repeated canplay', async () => {
      const { video } = await renderPlayer({ start: true });
      const play = vi.spyOn(video, 'play').mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined);
      fireEvent.canPlay(video);
      fireEvent.canPlay(video);
      const manual = await screen.findByText(strings.series.playBlocked);
      expect(play).toHaveBeenCalledTimes(1);
      const button = within(manual.parentElement!).getByRole('button', { name: strings.series.play });
      button.focus();
      fireEvent.click(button);
      expect(play).toHaveBeenCalledTimes(2);
      fireEvent.play(video);
      expect(button).not.toBeInTheDocument();
      expect(video.parentElement).toHaveFocus();
    });

    it.each(['pause', 'seeking', 'pagehide'])('drops the start after %s', async event => {
      const { video } = await renderPlayer({ start: true });
      const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
      fireEvent(event === 'pagehide' ? window : video, new Event(event));
      fireEvent.canPlay(video);
      expect(play).not.toHaveBeenCalled();
    });

    it.each([0, 1, 2, undefined])('checks completion only after the ended save settles (%s)', async count => {
      const { video } = await renderPlayer({ start: false });
      const saveRequest = deferredResponse();
      fetchMock.mockReturnValueOnce(saveRequest.promise).mockResolvedValueOnce(jsonResponse({
        id: MOVIE_ID, title: TITLE, slug: 'series', description: '', genres: [], releaseYear: null,
        posterUrl: null, maturityRating: null, people: [], userRating: null, libraryStatus: null,
        status: 'PUBLISHED', contentType: 'TV_SEASON', availability: 'PLAYABLE', partLabel: null,
        expectedEpisodeCount: 12, playableEpisodeCount: 2, episodeCount: 3, completedPlayableEpisodeCount: count
      }));
      startPlaying(video, 540);
      expect(screen.queryByText(strings.series.latest)).toBeNull();
      setPlayback(video, { time: 600, paused: true, ended: true });
      fireEvent.ended(video);
      await settle();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText(strings.series.latest)).toBeInTheDocument();
      saveRequest.resolve(jsonResponse(progressResponse()));
      await settle();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText(count === 2 ? strings.series.finished : strings.series.latest)).toBeInTheDocument();
    });

    it('cancels an outstanding recheck when the viewer seeks, ignoring a duplicate click', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      const read = deferredResponse();
      fetchMock.mockReturnValueOnce(read.promise);
      const button = screen.getByRole('button', { name: /Tập tiếp theo/ });
      fireEvent.click(button);
      fireEvent.click(button);
      await settle();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fireEvent.seeking(video);
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
      read.resolve(jsonResponse(playbackInfo({ nextEpisodeUnavailable: true })));
      await settle();
      expect(button).toBeInTheDocument();
    });

    it('explains when the recheck finds no successor before ended', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      fetchMock.mockResolvedValueOnce(jsonResponse(playbackInfo()));
      fireEvent.click(screen.getByRole('button', { name: /Tập tiếp theo/ }));
      expect(await screen.findByText(strings.series.latest)).toBeInTheDocument();
      expect(document.querySelector('video')).toBe(video);
    });

    it('returns focus to the fullscreen frame when a prefixed switch recheck resolves', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      const read = deferredResponse();
      fetchMock.mockReturnValueOnce(read.promise);
      const next = screen.getByRole('button', { name: /Tập tiếp theo/ });
      next.focus();
      fireEvent.click(next);
      const other = screen.getByRole('button', { name: 'Sign in Bob' });
      other.focus();
      const frame = video.parentElement!;
      const focus = vi.spyOn(frame, 'focus');
      Object.defineProperty(document, 'webkitFullscreenElement', { configurable: true, value: frame });
      try {
        read.resolve(jsonResponse(playbackInfo({ nextEpisode: successor })));
        await waitFor(() => expect(focus).toHaveBeenCalledWith({ preventScroll: true }));
      } finally {
        Reflect.deleteProperty(document, 'webkitFullscreenElement');
        focus.mockRestore();
      }
    });

    it.each([200, 404, 409])('does not reclaim outside focus on a late %s recheck', async status => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      const read = deferredResponse();
      fetchMock.mockReturnValueOnce(read.promise);
      const next = screen.getByRole('button', { name: /Tập tiếp theo/ });
      next.focus();
      fireEvent.click(next);
      const other = screen.getByRole('button', { name: 'Sign in Bob' });
      other.focus();
      read.resolve(jsonResponse(status === 200 ? playbackInfo({ nextEpisodeUnavailable: true })
        : { code: 'EPISODE_NOT_FOUND', status }, status));
      expect(await screen.findByText(strings.series.blocked)).toBeInTheDocument();
      expect(other).toHaveFocus();
    });

    it.each([404, 409])('keeps the current episode after a %s recheck', async status => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      fetchMock.mockResolvedValueOnce(jsonResponse({ code: 'EPISODE_NOT_FOUND', status }, status));
      fireEvent.click(screen.getByRole('button', { name: /Tập tiếp theo/ }));
      expect(await screen.findByText(strings.series.blocked)).toBeInTheDocument();
      expect(document.querySelector('video')).toBe(video);
    });

    it('shows the changed successor after retry without starting it', async () => {
      const { video } = await renderPlayer({ start: false, playbackInfo: playbackInfo({ nextEpisode: successor }) });
      fireEvent.canPlay(video);
      fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(jsonResponse(playbackInfo({
        nextEpisode: { episodeId: THIRD_ASSET_ID, displayLabel: '3' }
      })));
      fireEvent.click(screen.getByRole('button', { name: /Tập tiếp theo/ }));
      fireEvent.click(await screen.findByRole('button', { name: strings.common.retry }));
      expect(await screen.findByRole('button', { name: /Tập tiếp theo · Tập 3/ })).toBeInTheDocument();
      expect(document.querySelector('video')).toBe(video);
    });
  });

  describe('engine selection (ADR-011 D1, D5)', () => {
    it('shows the unsupported-browser state when Hls.isSupported() is false', async () => {
      FakeHls.supported = false;

      await renderPlayer({ expectHls: false });

      expect(playerAlert()).toHaveTextContent(strings.player.unsupportedBrowser);
      expect(FakeHls.instances).toHaveLength(0);
      expect(screen.queryByRole('button', { name: strings.common.retry })).not.toBeInTheDocument();
    });

    it('takes the hls.js path even when canPlayType answers positively for HLS', async () => {
      const canPlayType = vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');

      const { video } = await renderPlayer();

      expect(FakeHls.latest().media).toBe(video);
      expect(FakeHls.latest().loadedSources).toEqual([MANIFEST_URL]);
      expect(canPlayType).not.toHaveBeenCalled();
    });

    it('never assigns the manifest URL to video.src or a source element', async () => {
      const { video } = await renderPlayer();

      expect(video.getAttribute('src')).toBeNull();
      expect(video.src).not.toContain('master.m3u8');
      expect(video.querySelector('source')).toBeNull();
    });
  });

  describe('start position and autoplay (ADR-011 D8)', () => {
    it('loads paused at the resume position through startPosition', async () => {
      const play = vi.spyOn(HTMLMediaElement.prototype, 'play');

      const { video } = await renderPlayer({ playbackInfo: playbackInfo({ resumeSeconds: 754 }) });
      fireEvent(video, new Event('canplay'));

      expect(FakeHls.latest().config.startPosition).toBe(754);
      expect(video).not.toHaveAttribute('autoplay');
      expect(play).not.toHaveBeenCalled();
    });

    it('starts at the beginning when the resume position is 0', async () => {
      await renderPlayer({ playbackInfo: playbackInfo({ resumeSeconds: 0 }) });

      expect(FakeHls.latest().config.startPosition).toBe(-1);
    });

    it('shows no error and saves nothing when play() is rejected', async () => {
      const notAllowed = new DOMException('Playback needs a user gesture', 'NotAllowedError');
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(notAllowed);
      const { video } = await renderPlayer();
      fireEvent(video, new Event('canplay'));

      await expect(video.play()).rejects.toBe(notAllowed);
      await settle();

      expect(playerAlert()).toBeNull();
      expect(FakeHls.latest().destroyed).toBe(false);
      expect(progressSaves()).toEqual([]);
    });
  });

  describe('controls and accessibility (ADR-011 D6, D7)', () => {
    it('renders a native video with controls and playsinline, labelled with the movie title', async () => {
      vi.stubEnv('VITE_PLAYER_CONTROLS', 'native');
      const { video } = await renderPlayer();

      expect(video).toHaveAttribute('aria-label', TITLE);
      expect(video).toHaveAttribute('controls');
      expect(video).toHaveAttribute('playsinline');
    });

    it('keeps one HLS run through custom controls and removes them on identity loss', async () => {
      vi.stubEnv('VITE_PLAYER_CONTROLS', 'custom');
      const { video } = await renderPlayer();
      expect(video).not.toHaveAttribute('controls');
      const frame = screen.getByRole('group', { name: TITLE });
      const run = FakeHls.latest();
      fireEvent.canPlay(video);
      frame.focus();
      fireEvent.keyDown(frame, { key: 't' });
      fireEvent.click(screen.getByRole('button', { name: /Tốc độ phát/ }));
      fireEvent.click(screen.getByRole('menuitemradio', { name: '1,25x' }));
      expect(video.playbackRate).toBe(1.25);
      expect(FakeHls.instances).toEqual([run]);
      expect(run.destroyed).toBe(false);
      vi.spyOn(authApi, 'login').mockResolvedValue(authResponse(BOB, 'bob-token'));
      fireEvent.click(screen.getByRole('button', { name: 'Sign in Bob' }));
      await waitFor(() => expect(run.destroyed).toBe(true));
      expect(screen.queryByRole('slider')).toBeNull();
      expect(FakeHls.instances).toHaveLength(1);
    });

    it('announces the initial load in a status region until the video can play', async () => {
      const { video } = await renderPlayer();

      expect(screen.getByRole('status')).toHaveTextContent(strings.player.loadingVideo);
      fireEvent(video, new Event('canplay'));

      expect(screen.getByRole('status')).toHaveTextContent('');
    });

    it('shows a rebuffering spinner that is hidden from assistive technology', async () => {
      const { video } = await renderPlayer();
      fireEvent(video, new Event('canplay'));

      fireEvent(video, new Event('waiting'));
      expect(screen.getByTestId('player-buffering')).toHaveAttribute('aria-hidden', 'true');

      fireEvent(video, new Event('playing'));
      expect(screen.queryByTestId('player-buffering')).not.toBeInTheDocument();
    });
  });

  describe('error states (ADR-011 D7)', () => {
    it('ignores a non-fatal error', async () => {
      const { video } = await renderPlayer();
      fireEvent(video, new Event('canplay'));

      emitError({ type: FakeHls.ErrorTypes.NETWORK_ERROR, details: 'fragLoadError', fatal: false });

      expect(playerAlert()).toBeNull();
      expect(FakeHls.latest().destroyed).toBe(false);
    });

    it('recovers the first fatal media error and shows the playback error on the second', async () => {
      const { video } = await renderPlayer();
      seekTo(video, 64);
      const mediaError = { type: FakeHls.ErrorTypes.MEDIA_ERROR, details: 'bufferAppendError', fatal: true };

      emitError(mediaError);
      expect(FakeHls.latest().recoverMediaErrorCount).toBe(1);
      expect(FakeHls.latest().startLoadPositions).toEqual([64]);
      expect(playerAlert()).toBeNull();

      emitError(mediaError);
      expect(FakeHls.latest().recoverMediaErrorCount).toBe(1);
      expect(FakeHls.latest().destroyed).toBe(true);
      expect(playerAlert()).toHaveTextContent(strings.player.playbackError);
    });

    it('counts the reset hls.js runs itself as the one recovery and refuses a second one', async () => {
      const { video } = await renderPlayer();
      seekTo(video, 64);

      // hls.js 1.7.4 resets the media source itself before its listeners see the error.
      act(() => {
        FakeHls.latest().recoverMediaError();
      });
      emitError(libraryResetError());
      expect(FakeHls.latest().recoverMediaErrorCount).toBe(1);
      expect(FakeHls.latest().startLoadPositions).toEqual([64]);
      expect(playerAlert()).toBeNull();

      act(() => {
        FakeHls.latest().recoverMediaError();
      });
      emitError(libraryResetError());
      expect(FakeHls.latest().recoverMediaErrorCount).toBe(1);
      expect(playerAlert()).toHaveTextContent(strings.player.playbackError);
    });

    it('shows the unsupported state for a codec the browser cannot decode', async () => {
      await renderPlayer();

      emitError({
        type: FakeHls.ErrorTypes.MEDIA_ERROR,
        details: FakeHls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR,
        fatal: true
      });

      expect(playerAlert()).toHaveTextContent(strings.player.unsupportedBrowser);
      expect(FakeHls.latest().recoverMediaErrorCount).toBe(0);
    });

    it.each([
      ['503', 503],
      ['no status', undefined]
    ])('shows Retry for a fatal network error with %s and retries at the current position', async (_name, code) => {
      const { video } = await renderPlayer();
      seekTo(video, 321.6);

      emitError(fatalNetworkError(SEGMENT_URL, code));
      await settle();

      expect(FakeHls.instances[0].destroyed).toBe(true);
      expect(playerAlert()).toHaveTextContent(strings.player.fetchError);
      fireEvent.click(within(playerAlert()!).getByRole('button', { name: strings.common.retry }));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(FakeHls.latest().config.startPosition).toBe(321.6);
      expect(FakeHls.latest().loadedSources).toEqual([MANIFEST_URL]);
    });

    it('reloads the player with the new current asset at the current position after a 404', async () => {
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ videoAssetId: NEW_ASSET_ID }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      seekTo(video, 88.2);

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
      expect(FakeHls.instances[0].destroyed).toBe(true);
      expect(FakeHls.latest().loadedSources).toEqual([NEW_MANIFEST_URL]);
      expect(FakeHls.latest().config.startPosition).toBe(88.2);
    });

    it('keeps the resume position for a reload before the video has reached it', async () => {
      const replacement = playbackInfo({ videoAssetId: NEW_ASSET_ID, durationSeconds: 3600 });
      const reloadPlaybackInfo = vi.fn(async () => replacement);
      const initial = playbackInfo({ resumeSeconds: 754, durationSeconds: 3600 });
      const { video } = await renderPlayer({ playbackInfo: initial, reloadPlaybackInfo });
      // hls.js has not moved the video to its start position yet, so currentTime still reads 0.
      setPlayback(video, { time: 0, paused: true });
      fireEvent(video, new Event('timeupdate'));

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(FakeHls.latest().config.startPosition).toBe(754);
    });

    it.each([
      ['404 MOVIE_NOT_FOUND', 404, 'MOVIE_NOT_FOUND'],
      ['409 VIDEO_NOT_READY', 409, 'VIDEO_NOT_READY']
    ])('shows "no longer available" when the refetch after a 404 answers %s', async (_name, status, code) => {
      const reloadPlaybackInfo = vi.fn(async (): Promise<PlaybackInfo> => {
        throw new ApiRequestError(status, apiError(status, code));
      });
      await renderPlayer({ reloadPlaybackInfo });

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      expect(await findPlayerAlert()).toHaveTextContent(strings.player.unavailable);
      expect(FakeHls.instances).toHaveLength(1);
      expect(screen.queryByRole('button', { name: strings.common.retry })).not.toBeInTheDocument();
    });

    it('shows Retry when the refetch after a 404 fails', async () => {
      const reloadPlaybackInfo = vi.fn(async (): Promise<PlaybackInfo> => {
        throw new TypeError('Failed to fetch');
      });
      await renderPlayer({ reloadPlaybackInfo });

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      expect(await findPlayerAlert()).toHaveTextContent(strings.player.fetchError);
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
    });
  });

  describe('load errors that stop loading at once (ADR-011 addendum 2026-11-22)', () => {
    it('stops at once on a non-fatal fragment 404 and refetches the playback info once', async () => {
      const reloadPlaybackInfo = vi.fn(async (): Promise<PlaybackInfo> => {
        throw new ApiRequestError(404, apiError(404, 'MOVIE_NOT_FOUND'));
      });
      await renderPlayer({ reloadPlaybackInfo });

      emitError(nonFatalLoadError(SEGMENT_URL, 404));
      emitError(fatalNetworkError(SEGMENT_URL, 404));

      expect(await findPlayerAlert()).toHaveTextContent(strings.player.unavailable);
      expect(FakeHls.latest().stopLoadCount).toBe(1);
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
    });

    it('stops at once and ends the session when the resend after the recovery gets 401', async () => {
      await renderPlayer();
      mockRefresh(async () => authResponse(ALICE, 'alice-token-2'));
      const load = loadThroughPlayer(SEGMENT_URL);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(1));
      FakeLoaderXhr.latestSent().respond(401);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(2));

      // hls.js reports the load error before React renders the ended session, as in the browser.
      act(() => {
        FakeLoaderXhr.latestSent().respond(401);
        FakeHls.latest().emitError(nonFatalLoadError(SEGMENT_URL, 401, load.lastErrorDetails()));
      });

      expect(load.callbacks.onError).toHaveBeenCalledTimes(1);
      expect(FakeHls.latest().stopLoadCount).toBe(1);
      expect(await findPlayerAlert()).toHaveTextContent(strings.player.signInAgain);
      await waitFor(() => expect(screen.getByTestId('identity')).toHaveTextContent('signed-out'));
    });

    it.each([
      ['503', new ApiRequestError(503, apiError(503, 'AUTH_STATE_UNAVAILABLE'))],
      ['a network error', new TypeError('Failed to fetch')],
      ['a timeout', new DOMException('Authentication request timed out', 'TimeoutError')]
    ])('stops at once and shows Retry, keeping the session, when the refresh fails with %s', async (
      _name,
      refreshFailure
    ) => {
      await renderPlayer();
      mockRefresh(async () => {
        throw refreshFailure;
      });
      const load = loadThroughPlayer(SEGMENT_URL);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(1));
      FakeLoaderXhr.latestSent().respond(401);
      await waitFor(() => expect(load.callbacks.onError).toHaveBeenCalledTimes(1));

      emitError(nonFatalLoadError(SEGMENT_URL, 0, load.lastErrorDetails()));

      expect(FakeHls.latest().stopLoadCount).toBe(1);
      expect(await findPlayerAlert()).toHaveTextContent(strings.player.fetchError);
      expect(within(playerAlert()!).getByRole('button', { name: strings.common.retry })).toBeInTheDocument();
      expect(screen.getByTestId('identity')).toHaveTextContent(ALICE.id);
      expect(FakeLoaderXhr.sentRequests()).toHaveLength(1);
    });

    it('leaves a non-fatal fragment 503 to the hls.js backoff', async () => {
      await renderPlayer();

      emitError(nonFatalLoadError(SEGMENT_URL, 503));
      await settle();

      expect(FakeHls.latest().stopLoadCount).toBe(0);
      expect(playerAlert()).toBeNull();
    });
  });

  describe('authentication (ADR-011 D2)', () => {
    it('shows Retry for a fatal 401 that authentication did not decide', async () => {
      await renderPlayer();

      emitError(fatalNetworkError(SEGMENT_URL, 401));

      expect(await findPlayerAlert()).toHaveTextContent(strings.player.fetchError);
      expect(screen.getByTestId('identity')).toHaveTextContent(ALICE.id);
    });

    it('loads playlists and fragments through the authenticated loader', async () => {
      await renderPlayer();
      const config = FakeHls.latest().config;

      expect(config.pLoader).toBe(config.fLoader);
      expect((config.fLoader as unknown as { prototype: object }).prototype).toBeInstanceOf(XhrLoader);
      expect(config.xhrSetup).toBeUndefined();
    });

    it('sends the current token on every HLS request', async () => {
      await renderPlayer();

      loadThroughPlayer(SEGMENT_URL);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(1));

      const request = FakeLoaderXhr.latestSent();
      expect(request.headers.authorization).toBe('Bearer alice-token-1');
      expect(request.url).not.toContain('token');
      expect(request.withCredentials).toBe(false);
    });

    it('recovers a 401 once through the shared refresh and resends with the new token', async () => {
      await renderPlayer();
      const refresh = mockRefresh(async () => authResponse(ALICE, 'alice-token-2'));
      const load = loadThroughPlayer(SEGMENT_URL);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(1));

      FakeLoaderXhr.latestSent().respond(401);
      await waitFor(() => expect(FakeLoaderXhr.sentRequests()).toHaveLength(2));
      FakeLoaderXhr.latestSent().respond(200, 'segment');

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(FakeLoaderXhr.latestSent().headers.authorization).toBe('Bearer alice-token-2');
      expect(load.callbacks.onSuccess).toHaveBeenCalledTimes(1);
      expect(load.callbacks.onError).not.toHaveBeenCalled();
    });

    it('destroys the player when another account signs in, and the new session stays', async () => {
      await renderPlayer();
      vi.spyOn(authApi, 'login').mockResolvedValue(authResponse(BOB, 'bob-token'));

      fireEvent.click(screen.getByRole('button', { name: 'Sign in Bob' }));

      await waitFor(() => expect(screen.getByTestId('identity')).toHaveTextContent(BOB.id));
      expect(FakeHls.latest().destroyed).toBe(true);
      expect(playerAlert()).toHaveTextContent(strings.player.accountChanged);
      expect(FakeHls.instances).toHaveLength(1);
    });

    it('destroys the player when the viewer signs out', async () => {
      await renderPlayer();
      vi.spyOn(authApi, 'logout').mockResolvedValue(undefined);

      fireEvent.click(screen.getByRole('button', { name: strings.auth.signOut }));

      await waitFor(() => expect(FakeHls.latest().destroyed).toBe(true));
      expect(playerAlert()).toHaveTextContent(strings.player.signInAgain);
    });
  });

  describe('progress saves (ADR-011 D13)', () => {
    it('saves nothing before playback first starts', async () => {
      const { video, unmount } = await renderPlayer();
      setPlayback(video, { time: 30, paused: true });

      fireEvent(video, new Event('pause'));
      fireEvent(video, new Event('seeked'));
      hidePage();
      window.dispatchEvent(new Event('pagehide'));
      unmount();
      await settle();

      expect(progressSaves()).toEqual([]);
    });

    it('saves every 10 seconds while playing, in whole seconds, with the video asset ID', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { video } = await renderPlayer();

      startPlaying(video, 4.2);
      setPlayback(video, { time: 14.9 });
      await advanceSeconds(10);
      setPlayback(video, { time: 24.1 });
      await advanceSeconds(10);

      expect(progressSaves()).toEqual([save(14), save(24)]);
      expect(progressRequestUrls()).toEqual([progressUrl(), progressUrl()]);
    });

    it('stops the 10-second saves while paused', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { video } = await renderPlayer();
      startPlaying(video, 10);

      setPlayback(video, { time: 12.5, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      await advanceSeconds(30);

      expect(progressSaves()).toEqual([save(12)]);
    });

    it('sends the ended save after a pause save in the same second', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const { video } = await renderPlayer();
      startPlaying(video, 590);

      setPlayback(video, { time: 596.4, paused: true });
      fireEvent(video, new Event('pause'));
      setPlayback(video, { time: 596.7, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      await settle();

      expect(progressSaves()).toEqual([save(596), save(596, true)]);
    });

    it('saves after a seek and when the page becomes hidden', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 5);

      setPlayback(video, { time: 120.8 });
      fireEvent(video, new Event('seeked'));
      await settle();
      setPlayback(video, { time: 131.2 });
      hidePage();
      await settle();

      expect(progressSaves()).toEqual([save(120), save(131)]);
    });

    it('saves at pagehide with a keepalive fetch and the latest position', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 5);

      setPlayback(video, { time: 47.3 });
      window.dispatchEvent(new Event('pagehide'));

      const keepaliveCalls = fetchMock.mock.calls.filter(([, init]) => init?.keepalive === true);
      expect(keepaliveCalls).toHaveLength(1);
      expect(JSON.parse(String(keepaliveCalls[0][1]?.body))).toEqual(save(47));
      expect(new Headers(keepaliveCalls[0][1]?.headers).get('Authorization')).toBe('Bearer alice-token-1');
      expect(String(keepaliveCalls[0][0])).not.toContain('token');
    });

    it('saves when the player unmounts', async () => {
      const { video, unmount } = await renderPlayer();
      startPlaying(video, 5);
      setPlayback(video, { time: 63.9 });

      unmount();
      await settle();

      expect(progressSaves()).toEqual([save(63)]);
    });

    it('keeps playing when a save fails, and sends the position again at the next trigger', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 5);
      fetchMock.mockImplementationOnce(async () => jsonResponse(apiError(500, 'INTERNAL_ERROR'), 500));

      setPlayback(video, { time: 20, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      fireEvent(video, new Event('seeked'));
      await settle();

      expect(progressSaves()).toEqual([save(20), save(20)]);
      expect(playerAlert()).toBeNull();
      expect(FakeHls.latest().destroyed).toBe(false);
    });

    it('marks the continue-watching list stale after a successful save, not after a failed one', async () => {
      const { video, queryClient } = await renderPlayer();
      queryClient.setQueryData(progressKeys.continueWatching(), []);
      startPlaying(video, 5);
      fetchMock.mockImplementationOnce(async () => jsonResponse(apiError(500, 'INTERNAL_ERROR'), 500));

      setPlayback(video, { time: 20, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();

      expect(progressSaves()).toEqual([save(20)]);
      expect(queryClient.getQueryState(progressKeys.continueWatching())?.isInvalidated).toBe(false);

      fireEvent(video, new Event('seeked'));
      await settle();

      expect(progressSaves()).toEqual([save(20), save(20)]);
      expect(queryClient.getQueryState(progressKeys.continueWatching())?.isInvalidated).toBe(true);
    });

    it('lets a new visit wait for the save in flight and the last save queued behind it at unmount', async () => {
      const { video, unmount } = await renderPlayer();
      startPlaying(video, 5);
      const heldSaves: Array<() => void> = [];
      const holdSave = () => new Promise<Response>((resolve) => {
        heldSaves.push(() => resolve(jsonResponse(progressResponse())));
      });
      fetchMock.mockImplementationOnce(holdSave).mockImplementationOnce(holdSave);
      setPlayback(video, { time: 40, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      setPlayback(video, { time: 57.4, paused: true });

      unmount();
      await settle();
      let waited = false;
      void waitForClosingPlayerSaves(MOVIE_ID, ALICE.id).then(() => {
        waited = true;
      });
      await settle();
      expect(progressSaves()).toEqual([save(40)]);
      expect(waited).toBe(false);

      heldSaves[0]();
      await settle();
      expect(progressSaves()).toEqual([save(40), save(57)]);
      expect(waited).toBe(false);

      heldSaves[1]();
      await settle();
      expect(waited).toBe(true);
    });

    it('lets a new visit wait for the last save that the unmount itself sends', async () => {
      const { video, unmount } = await renderPlayer();
      startPlaying(video, 5);
      let releaseSave: () => void = () => undefined;
      fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
        releaseSave = () => resolve(jsonResponse(progressResponse()));
      }));
      setPlayback(video, { time: 57.4, paused: true });

      unmount();
      await settle();
      let waited = false;
      void waitForClosingPlayerSaves(MOVIE_ID, ALICE.id).then(() => {
        waited = true;
      });
      await settle();
      expect(progressSaves()).toEqual([save(57)]);
      expect(waited).toBe(false);

      releaseSave();
      await settle();
      expect(waited).toBe(true);
    });

    it('adopts a later generation in place after A to B to A on the same timeline', async () => {
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ activationGeneration: '3' }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 8);
      fetchMock.mockImplementationOnce(async () => jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      setPlayback(video, { time: 63, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(FakeHls.instances).toHaveLength(1);
      expect(progressSaves()).toEqual([save(63), { ...save(63), activationGeneration: '3' }]);
    });

    it('shares one refetch with HLS and uses the server position on a different timeline', async () => {
      let complete!: (info: PlaybackInfo) => void;
      const reloadPlaybackInfo = vi.fn(() => new Promise<PlaybackInfo>(resolve => {
        complete = resolve;
      }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 8);
      fetchMock.mockImplementationOnce(async () => jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      setPlayback(video, { time: 63, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      emitError(fatalNetworkError(SEGMENT_URL, 404));
      complete(playbackInfo({ timelineId: THIRD_ASSET_ID, activationGeneration: '3', resumeSeconds: 4 }));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(reloadPlaybackInfo).toHaveBeenCalledOnce();
      expect(FakeHls.latest().config.startPosition).toBe(4);
      expect(progressSaves()).toEqual([save(63)]);
    });

    it('does not send an exit save when an activation obscures a progress reset while paused', async () => {
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ activationGeneration: '3', progressGeneration: 9 }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 8);
      fetchMock.mockImplementationOnce(async () => jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      setPlayback(video, { time: 63, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      fireEvent(window, new Event('pagehide'));
      expect(progressSaves()).toEqual([save(63)]);
      startPlaying(video, 64);
      setPlayback(video, { time: 65, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(progressSaves().at(-1)).toEqual({ ...save(65), activationGeneration: '3', progressGeneration: 9 });
    });

    it('reloads with the new asset after 409 VIDEO_ASSET_NOT_CURRENT and saves for that asset', async () => {
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ videoAssetId: NEW_ASSET_ID }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 5);
      const notCurrent = apiError(409, 'VIDEO_ASSET_NOT_CURRENT');
      fetchMock.mockImplementationOnce(async () => jsonResponse(notCurrent, 409));

      setPlayback(video, { time: 70.4, paused: true });
      fireEvent(video, new Event('pause'));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
      expect(FakeHls.latest().loadedSources).toEqual([NEW_MANIFEST_URL]);
      expect(FakeHls.latest().config.startPosition).toBe(70.4);

      const newVideo = document.querySelector('video') as HTMLVideoElement;
      setPlayback(newVideo, { time: 75, paused: true });
      fireEvent(newVideo, new Event('seeked'));
      await settle();
      expect(progressSaves().at(-1)).toEqual({ ...save(75), videoAssetId: NEW_ASSET_ID });
    });
  });

  it('follows the media clock on both sides of an exact millisecond boundary', async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    const text = 'WEBVTT\n\n00:00:00.500 --> 00:00:01.001\nFirst\n\n00:00:01.001 --> 00:00:02.002\nSecond\n\n';
    const path = '/video-assets/' + ASSET_ID + '/subtitles/7/' + NEW_ASSET_ID;
    const tracks = [{ id: NEW_ASSET_ID, forced: false, path, byteLength: text.length }];
    fetchMock.mockResolvedValueOnce(new Response(text, {
      headers: { 'Content-Type': 'text/vtt', 'Content-Length': String(text.length) }
    }));
    const { video } = await renderPlayer({
      playbackInfo: playbackInfo({ vietsub: { mode: 'SIDECAR', revision: '7', tracks } })
    });
    await settle();
    const at = (time: number) => {
      video.currentTime = time;
      fireEvent.timeUpdate(video);
      return document.querySelector('.vod-subtitles')?.textContent;
    };
    expect(at(1.001 - Number.EPSILON)).toBe('First');
    expect(at(1.001)).toBe('Second');
    expect(at(1.001 + Number.EPSILON)).toBe('Second');
    expect(at(2.002)).toBeUndefined();
  });

  it.each([false, true])('uses the manual load deadline for the replacement set (prior signs %s)', async hadSigns => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const body = (forced: boolean) =>
      'WEBVTT\n\n00:00:00.000 --> 00:00:08.000\n' + (forced ? 'EXIT' : 'Hello') + '\n\n';
    const track = (revision: string, forced: boolean) => {
      const id = forced ? THIRD_ASSET_ID : NEW_ASSET_ID;
      return { id, forced, path: `/video-assets/${ASSET_ID}/subtitles/${revision}/${id}`,
        byteLength: body(forced).length, language: 'vi', label: 'vi', default: !forced };
    };
    const tracks = [track('1', false), ...(hadSigns ? [track('1', true)] : [])];
    const subtitles = [track('2', false), track('2', true)];
    const reads: string[] = [];
    fetchMock.mockImplementation(async url => {
      const path = String(url).slice('/api/v1'.length);
      if (path.endsWith('/playback')) {
        return jsonResponse({ ...playbackInfo(), vietsubMode: 'SIDECAR', vietsubRevision: '2', subtitles });
      }
      reads.push(path);
      if (path === tracks[0].path) return new Response(null, { status: reads.length === 1 ? 403 : 404 });
      const text = body(path.endsWith(THIRD_ASSET_ID));
      return new Response(text, { headers: { 'Content-Type': 'text/vtt', 'Content-Length': String(text.length) } });
    });
    await renderPlayer({ playbackInfo: playbackInfo({ vietsub: { mode: 'SIDECAR', revision: '1', tracks } }) });
    const retry = await screen.findByRole('button', { name: strings.common.retry + ' ' + strings.vietsub.dialogue });
    now.mockReturnValue(21_000);
    fireEvent.click(retry);
    await settle();
    expect(reads).toEqual([...tracks, tracks[0], ...subtitles].map(item => item.path));
    expect(playerAlert()).toBeNull();
    expect(FakeHls.instances).toHaveLength(1);
  });

  describe('progress generation recovery (ADR-022 D3)', () => {
    const superseded = apiError(409, 'PROGRESS_SUPERSEDED');

    it.each(['7', '8'])('ignores a late progress recheck for revision %s after withdrawal', async revision => {
      const path = `/video-assets/${ASSET_ID}/subtitles/7/${NEW_ASSET_ID}`;
      const info = playbackInfo({ vietsub: { mode: 'SIDECAR', revision: '7',
        tracks: [{ id: NEW_ASSET_ID, forced: false, path, byteLength: 10 }] } });
      const vtt = deferredResponse();
      let finish!: (answer: PlaybackInfo) => void;
      const reloadPlaybackInfo = vi.fn(() => new Promise<PlaybackInfo>(resolve => {
        finish = resolve;
      }));
      const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/subtitles/'));
      fetchMock.mockReturnValueOnce(vtt.promise);
      const { video } = await renderPlayer({ playbackInfo: info, reloadPlaybackInfo });
      expect(reads()).toHaveLength(1);
      startPlaying(video, 10);
      fetchMock.mockResolvedValueOnce(jsonResponse(superseded, 409));
      fireEvent.seeked(video);
      await settle();
      expect(reloadPlaybackInfo).toHaveBeenCalledOnce();

      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      vtt.resolve(new Response(null, { status: 404 }));
      await settle();
      expect(playerAlert()).toHaveTextContent(strings.vietsub.invalid);
      finish({ ...info, progressGeneration: 1, vietsub: { mode: 'SIDECAR', revision,
        tracks: [{ id: NEW_ASSET_ID, forced: false, path: path.replace('/7/', '/' + revision + '/'), byteLength: 10 }] } });
      await settle();

      expect(reads()).toHaveLength(1);
      expect(playerAlert()).toHaveTextContent(strings.vietsub.invalid);
      expect(FakeHls.instances).toHaveLength(1);
      expect(progressSaves().at(-1)).toMatchObject({ progressGeneration: 1 });
    });

    it('drops a queued save and records the current position while playback continues', async () => {
      const slowSave = deferredResponse();
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ progressGeneration: 1 }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 10);
      fetchMock.mockImplementationOnce(() => slowSave.promise);
      fireEvent(video, new Event('seeked'));
      await settle();

      setPlayback(video, { time: 25 });
      fireEvent(video, new Event('seeked'));
      setPlayback(video, { time: 30 });
      slowSave.resolve(jsonResponse(superseded, 409));
      await settle();

      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
      expect(FakeHls.instances).toHaveLength(1);
      expect(progressSaves()).toEqual([save(10), { ...save(30), progressGeneration: 1 }]);
    });

    it('waits for playing when playback stayed ended through the refetch, including pagehide', async () => {
      const reloadPlaybackInfo = vi.fn(async () => playbackInfo({ progressGeneration: 1 }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 50);
      fetchMock.mockImplementationOnce(async () => jsonResponse(superseded, 409));
      setPlayback(video, { time: 100, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      await settle();

      window.dispatchEvent(new Event('pagehide'));
      seekTo(video, 95);
      await settle();
      expect(progressSaves()).toEqual([save(100, true)]);

      startPlaying(video, 10);
      setPlayback(video, { time: 15, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(progressSaves()).toEqual([save(100, true), { ...save(15), progressGeneration: 1 }]);
    });

    it('adopts the generation after playback briefly resumes while the refetch is pending', async () => {
      let finishRefetch: (value: PlaybackInfo) => void = () => undefined;
      const reloadPlaybackInfo = vi.fn(() => new Promise<PlaybackInfo>((resolve) => {
        finishRefetch = resolve;
      }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 10);
      fetchMock.mockImplementationOnce(async () => jsonResponse(superseded, 409));
      setPlayback(video, { time: 15, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();

      startPlaying(video, 25);
      setPlayback(video, { time: 35, paused: true });
      fireEvent(video, new Event('pause'));
      window.dispatchEvent(new Event('pagehide'));
      await settle();
      expect(progressSaves()).toEqual([save(15)]);

      finishRefetch(playbackInfo({ progressGeneration: 2 }));
      await settle();
      expect(progressSaves()).toEqual([save(15), { ...save(35), progressGeneration: 2 }]);
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
    });

    it('refetches a refused generation after retrying HLS on the same asset', async () => {
      const reloadPlaybackInfo = vi.fn<() => Promise<PlaybackInfo>>()
        .mockRejectedValueOnce(new Error('temporary failure'))
        .mockResolvedValueOnce(playbackInfo({ progressGeneration: 2 }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 10);
      fetchMock.mockImplementationOnce(async () => jsonResponse(superseded, 409));
      setPlayback(video, { time: 15, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();

      emitError(fatalNetworkError(SEGMENT_URL, 500));
      fireEvent.click(await screen.findByRole('button', { name: strings.common.retry }));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      startPlaying(document.querySelector('video') as HTMLVideoElement, 30);
      await settle();
      expect(progressSaves()).toEqual([save(15), { ...save(30), progressGeneration: 2 }]);
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(2);
    });

    it('retries a failed refetch on the next save trigger and adopts a replacement asset', async () => {
      const replacement = playbackInfo({ videoAssetId: NEW_ASSET_ID, progressGeneration: 3 });
      const reloadPlaybackInfo = vi.fn<() => Promise<PlaybackInfo>>()
        .mockRejectedValueOnce(new Error('temporary failure'))
        .mockResolvedValueOnce(replacement);
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 10);
      fetchMock.mockImplementationOnce(async () => jsonResponse(superseded, 409));
      setPlayback(video, { time: 15, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(progressSaves()).toEqual([save(15)]);

      seekTo(video, 25);
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      const newVideo = document.querySelector('video') as HTMLVideoElement;
      startPlaying(newVideo, 30);
      setPlayback(newVideo, { time: 40, paused: true });
      fireEvent(newVideo, new Event('pause'));
      await settle();
      expect(progressSaves()).toEqual([save(15), {
        ...save(40), videoAssetId: NEW_ASSET_ID, progressGeneration: 3
      }]);
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(2);
    });
  });

  describe('progress saves at the end of the video (ADR-011 D13)', () => {
    it('leaves the end on a seek within the same whole second', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 90);
      setPlayback(video, { time: 100.2, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      await settle();

      seekTo(video, 100.1);
      await settle();

      expect(progressSaves()).toEqual([save(100, true), save(100)]);
    });

    it('leaves the end on a seek to an earlier second, even less than one second back', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 90);
      setPlayback(video, { time: 100.2, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      await settle();

      seekTo(video, 99.5);
      await settle();

      expect(progressSaves()).toEqual([save(100, true), save(99)]);
    });
  });

  describe('asset checks shared by HLS 404 and progress 409 (ADR-011 D7, D13)', () => {
    it('fetches the playback info again for an HLS 404 after a progress 409 found the same asset', async () => {
      const reloadPlaybackInfo = vi.fn<() => Promise<PlaybackInfo>>()
        .mockResolvedValueOnce(playbackInfo())
        .mockResolvedValueOnce(playbackInfo({ videoAssetId: NEW_ASSET_ID }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 5);
      const notCurrent = apiError(409, 'VIDEO_ASSET_NOT_CURRENT');
      fetchMock.mockImplementationOnce(async () => jsonResponse(notCurrent, 409));
      setPlayback(video, { time: 30, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(2);
      expect(FakeHls.latest().loadedSources).toEqual([NEW_MANIFEST_URL]);
    });
  });

  describe('asset replacement (ADR-011 D7, D11, D13)', () => {
    it('does not carry finished over to a replacement of an asset that ended', async () => {
      const replacement = playbackInfo({ videoAssetId: NEW_ASSET_ID, durationSeconds: 900 });
      const { video } = await renderPlayer({ reloadPlaybackInfo: vi.fn(async () => replacement) });
      startPlaying(video, 590);
      const notCurrent = apiError(409, 'VIDEO_ASSET_NOT_CURRENT');
      fetchMock.mockImplementationOnce(async () => jsonResponse(notCurrent, 409));

      setPlayback(video, { time: 596, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      seekTo(document.querySelector('video') as HTMLVideoElement, 596);
      await settle();

      expect(progressSaves().at(-1)).toEqual({ ...save(596), videoAssetId: NEW_ASSET_ID });
    });

    it('ignores a late 409 about the previous asset after the player switched assets', async () => {
      const reloadPlaybackInfo = vi.fn<() => Promise<PlaybackInfo>>()
        .mockResolvedValueOnce(playbackInfo({ videoAssetId: NEW_ASSET_ID }))
        .mockResolvedValueOnce(playbackInfo({ videoAssetId: THIRD_ASSET_ID }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 5);
      const slowSave = deferredResponse();
      fetchMock.mockImplementationOnce(() => slowSave.promise);
      setPlayback(video, { time: 30, paused: true });
      fireEvent(video, new Event('pause'));

      emitError(fatalNetworkError(SEGMENT_URL, 404));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      slowSave.resolve(jsonResponse(apiError(409, 'VIDEO_ASSET_NOT_CURRENT'), 409));
      await settle();
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);

      emitError(fatalNetworkError(SEGMENT_URL, 404));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(3));
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(2);
      expect(FakeHls.latest().loadedSources).toEqual([`/hls/video-assets/${THIRD_ASSET_ID}/master.m3u8`]);
    });

    it('retries a replacement at its own start position when it fails before reaching it', async () => {
      const replacement = playbackInfo({ videoAssetId: NEW_ASSET_ID, durationSeconds: 30, resumeSeconds: 10 });
      const { video } = await renderPlayer({ reloadPlaybackInfo: vi.fn(async () => replacement) });
      startPlaying(video, 5);
      const notCurrent = apiError(409, 'VIDEO_ASSET_NOT_CURRENT');
      fetchMock.mockImplementationOnce(async () => jsonResponse(notCurrent, 409));
      setPlayback(video, { time: 120, paused: true });
      fireEvent(video, new Event('pause'));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(FakeHls.latest().config.startPosition).toBe(10);

      emitError(fatalNetworkError(SEGMENT_URL, 503));
      await settle();
      fireEvent.click(within(playerAlert()!).getByRole('button', { name: strings.common.retry }));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(3));
      expect(FakeHls.latest().config.startPosition).toBe(10);
    });
  });

  describe('progress and asset changes across reloads and accounts (ADR-011 D7, D11, D13)', () => {
    it('never sends the viewer\'s progress with the account that signs in next', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 5);
      setPlayback(video, { time: 42 });
      vi.spyOn(authApi, 'login').mockResolvedValue(authResponse(BOB, 'bob-token'));

      fireEvent.click(screen.getByRole('button', { name: 'Sign in Bob' }));
      await waitFor(() => expect(screen.getByTestId('identity')).toHaveTextContent(BOB.id));
      await settle();

      const progressWithBobToken = fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/progress')
        && new Headers(init?.headers).get('Authorization') === 'Bearer bob-token');
      expect(progressWithBobToken).toEqual([]);
    });

    it('keeps reporting finished after the end until the viewer plays again', async () => {
      const { video, unmount } = await renderPlayer();
      startPlaying(video, 590);
      const pauseSave = deferredResponse();
      fetchMock.mockImplementationOnce(() => pauseSave.promise);

      setPlayback(video, { time: 596.4, paused: true });
      fireEvent(video, new Event('pause'));
      setPlayback(video, { time: 596.7, paused: true, ended: true });
      fireEvent(video, new Event('ended'));
      hidePage();
      pauseSave.resolve(jsonResponse(progressResponse()));
      await settle();
      unmount();
      await settle();

      expect(progressSaves()).toEqual([save(596), save(596, true)]);
    });

    it('keeps saves in order across a Retry', async () => {
      const { video } = await renderPlayer();
      startPlaying(video, 5);
      const slowSave = deferredResponse();
      fetchMock.mockImplementationOnce(() => slowSave.promise);
      setPlayback(video, { time: 40, paused: true });
      fireEvent(video, new Event('pause'));
      emitError(fatalNetworkError(SEGMENT_URL, 503));
      await settle();

      fireEvent.click(within(playerAlert()!).getByRole('button', { name: strings.common.retry }));
      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      seekTo(document.querySelector('video') as HTMLVideoElement, 50);
      await settle();
      expect(progressSaves()).toEqual([save(40)]);

      slowSave.resolve(jsonResponse(progressResponse()));
      await settle();
      expect(progressSaves()).toEqual([save(40), save(50)]);
    });

    it('fetches the playback info again for an HLS 404 after a failed refetch for a progress 409', async () => {
      const reloadPlaybackInfo = vi.fn<() => Promise<PlaybackInfo>>()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(playbackInfo({ videoAssetId: NEW_ASSET_ID }));
      const { video } = await renderPlayer({ reloadPlaybackInfo });
      startPlaying(video, 5);
      const notCurrent = apiError(409, 'VIDEO_ASSET_NOT_CURRENT');
      fetchMock.mockImplementationOnce(async () => jsonResponse(notCurrent, 409));
      setPlayback(video, { time: 30, paused: true });
      fireEvent(video, new Event('pause'));
      await settle();
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(1);
      expect(playerAlert()).toBeNull();

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(reloadPlaybackInfo).toHaveBeenCalledTimes(2);
      expect(FakeHls.latest().loadedSources).toEqual([NEW_MANIFEST_URL]);
    });

    it('starts a shorter replacement at its resume position when the viewer was beyond its end', async () => {
      const replacement = playbackInfo({ videoAssetId: NEW_ASSET_ID, durationSeconds: 30, resumeSeconds: 0 });
      const { video } = await renderPlayer({ reloadPlaybackInfo: vi.fn(async () => replacement) });
      seekTo(video, 120);

      emitError(fatalNetworkError(SEGMENT_URL, 404));

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
      expect(FakeHls.latest().config.startPosition).toBe(-1);
    });
  });
});

interface RenderOptions {
  start?: boolean;
  playbackInfo?: PlaybackInfo;
  reloadPlaybackInfo?: () => Promise<PlaybackInfo>;
  expectHls?: boolean;
}

async function renderPlayer({
  start,
  playbackInfo: info = playbackInfo(),
  reloadPlaybackInfo = vi.fn(async () => info),
  expectHls = true
}: RenderOptions = {}) {
  const session = createAuthSession(authResponse(ALICE, 'alice-token-1'));
  installCookieSession(session, window.localStorage);
  const queryClient = new QueryClient();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider redirectToLogin={() => undefined}>
        <SessionControls />
        <MountedOnceSignedIn>
          <MemoryRouter>
            <VisitPath />
            <PlayerFrame title={TITLE} userId={ALICE.id} series={!!info.nextEpisode}>
              <HlsPlayer episodeId={MOVIE_ID} title={TITLE} playbackInfo={info} reloadPlaybackInfo={reloadPlaybackInfo}
                pendingStartRef={start === undefined ? undefined : { current: start }} />
            </PlayerFrame>
          </MemoryRouter>
        </MountedOnceSignedIn>
      </AuthProvider>
    </QueryClientProvider>
  );
  await waitFor(() => expect(document.querySelector('video')).toBeInTheDocument());
  const video = document.querySelector('video')!;
  if (expectHls) {
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
  }
  return { video, unmount: view.unmount, queryClient };
}

/** Mounts the player after sign-in and keeps it mounted, so the player itself sees identity changes. */
function MountedOnceSignedIn({ children }: PropsWithChildren) {
  const { isAuthenticated } = useAuth();
  const [mounted, setMounted] = useState(false);
  if (isAuthenticated && !mounted) {
    setMounted(true);
  }
  return mounted ? children : null;
}

function VisitPath() {
  return <span data-testid="visit">{useLocation().pathname}</span>;
}

function SessionControls() {
  const auth = useAuth();
  const signInBob = () => {
    void auth.login({ email: BOB.email, password: 'fixture-password' }).catch(() => undefined);
  };
  const signOut = () => {
    void auth.logout().catch(() => undefined);
  };
  return (
    <div>
      <p data-testid="identity">{auth.user?.id ?? 'signed-out'}</p>
      <button type="button" onClick={signInBob}>Sign in Bob</button>
      <button type="button" onClick={signOut}>{strings.auth.signOut}</button>
    </div>
  );
}

function playerAlert(): HTMLElement | null {
  const alerts = screen.queryAllByRole('alert');
  return alerts.find((alert) => alert.closest('[role=group]')) ?? null;
}

async function findPlayerAlert(): Promise<HTMLElement> {
  await waitFor(() => expect(playerAlert()).not.toBeNull());
  return playerAlert()!;
}

function emitError(data: Record<string, unknown>): void {
  act(() => {
    FakeHls.latest().emitError(data);
  });
}

function fatalNetworkError(url: string, code: number | undefined): Record<string, unknown> {
  return {
    type: FakeHls.ErrorTypes.NETWORK_ERROR,
    details: 'fragLoadError',
    fatal: true,
    response: { url, code }
  };
}

function nonFatalLoadError(url: string, code: number, networkDetails?: unknown): Record<string, unknown> {
  return {
    type: FakeHls.ErrorTypes.NETWORK_ERROR,
    details: FakeHls.ErrorDetails.FRAG_LOAD_ERROR,
    fatal: false,
    response: { url, code },
    networkDetails
  };
}

/** A playlist or fragment load through the loader class that the player installed in hls.js. */
function loadThroughPlayer(url: string) {
  const LoaderClass = FakeHls.latest().config.fLoader as unknown as new (config: object) => Loader<LoaderContext>;
  const loader = new LoaderClass({});
  const callbacks = {
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onTimeout: vi.fn(),
    onAbort: vi.fn()
  };
  const context = { url, responseType: 'text', type: 'media-fragment' } as LoaderContext;
  loader.load(context, loaderConfiguration(), callbacks as unknown as LoaderCallbacks<LoaderContext>);
  return {
    loader,
    callbacks,
    lastErrorDetails: (): unknown => callbacks.onError.mock.calls.at(-1)?.[2]
  };
}

function loaderConfiguration(): LoaderConfiguration {
  return {
    loadPolicy: { maxTimeToFirstByteMs: 10_000, maxLoadTimeMs: 20_000, timeoutRetry: null, errorRetry: null },
    timeout: 20_000,
    maxRetry: 0,
    retryDelay: 0,
    maxRetryDelay: 0
  };
}

function mockRefresh(implementation: () => Promise<ReturnType<typeof authResponse>>) {
  return vi.spyOn(authApi, 'refresh').mockImplementation(implementation);
}

function setPlayback(
  video: HTMLVideoElement,
  { time, paused = false, ended = false }: { time: number; paused?: boolean; ended?: boolean }
): void {
  Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: time });
  Object.defineProperty(video, 'paused', { configurable: true, value: paused });
  Object.defineProperty(video, 'ended', { configurable: true, value: ended });
}

/** The video reached `time` by a seek, such as hls.js moving it to the start position. */
function seekTo(video: HTMLVideoElement, time: number): void {
  setPlayback(video, { time, paused: true });
  fireEvent(video, new Event('seeked'));
}

function libraryResetError(): Record<string, unknown> {
  return {
    type: FakeHls.ErrorTypes.MEDIA_ERROR,
    details: FakeHls.ErrorDetails.MEDIA_SOURCE_REQUIRES_RESET,
    fatal: true,
    errorAction: { action: 0, flags: 16 }
  };
}

function deferredResponse() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve: (response: Response) => resolve(response) };
}

function startPlaying(video: HTMLVideoElement, time: number): void {
  setPlayback(video, { time });
  fireEvent(video, new Event('canplay'));
  fireEvent(video, new Event('playing'));
}

function hidePage(): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
}

async function advanceSeconds(seconds: number): Promise<void> {
  vi.advanceTimersByTime(seconds * 1000);
  await settle();
}

/** Let promise chains (progress saves, recoveries) run to completion. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let step = 0; step < 20; step += 1) {
      await Promise.resolve();
    }
  });
}

function progressCalls() {
  return fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith('/progress') && !init?.keepalive);
}

function progressSaves(): unknown[] {
  return progressCalls().map(([, init]) => JSON.parse(String(init?.body)));
}

function progressRequestUrls(): string[] {
  return progressCalls().map(([url, init]) => `${init?.method} ${String(url)}`);
}

function progressUrl(): string {
  return `PUT /api/v1/episodes/${MOVIE_ID}/progress`;
}

function save(currentSeconds: number, finished = false) {
  return { videoAssetId: ASSET_ID, currentSeconds, finished, activationGeneration: '1', progressGeneration: 0 };
}

function playbackInfo(overrides: Partial<PlaybackInfo> = {}): PlaybackInfo {
  const videoAssetId = overrides.videoAssetId ?? ASSET_ID;
  return {
    episodeId: MOVIE_ID,
    titleId: MOVIE_ID,
    videoAssetId,
    attempt: '1', markerRevision: '0',
    hlsManifestUrl: `/hls/video-assets/${videoAssetId}/master.m3u8`,
    resumeSeconds: 0,
    activationGeneration: '1', timelineId: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
    progressGeneration: 0,
    nextEpisode: null, nextEpisodeUnavailable: false,
    durationSeconds: 600,
    ...overrides
  };
}

function authResponse(user: UserProfile, accessToken: string) {
  return { user, accessToken, expiresInSeconds: 900 };
}

function progressResponse() {
  return { episodeId: MOVIE_ID, currentSeconds: 0, durationSeconds: 600, finished: false, lastPlayedAt: null };
}

function apiError(status: number, code: string) {
  return { timestamp: '2026-11-22T00:00:00Z', status, code, message: 'Fixture' };
}
