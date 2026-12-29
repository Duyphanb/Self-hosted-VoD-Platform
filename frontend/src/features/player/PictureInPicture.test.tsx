import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useContext, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controls as c } from '../../strings/playerControls';
import { watchCountdown } from './autoNext';
import { FrameContext, type CaptionState, type Phase } from './frameContext';
import { PlayerFrame } from './PlayerFrame';

function Session({ captions, phase }: { captions: CaptionState; phase: Phase }) {
  const { setCaptions, setPhase } = useContext(FrameContext)!;
  useLayoutEffect(() => {
    setPhase(phase);
    setCaptions(captions);
  }, [captions, phase, setCaptions, setPhase]);
  return <div className="vod-subtitles">Tiếng Việt</div>;
}

function player(captions: CaptionState = 'SIDECAR', phase: Phase = 'ready') {
  return <PlayerFrame title="Phim" userId="viewer">
    <Session phase={phase} captions={captions} />
  </PlayerFrame>;
}

const button = () => screen.getByRole('button', { name: c.pip });
const video = () => document.querySelector('video')!;
const open = () => act(async () => {
  fireEvent.click(button());
});

function windowFixture() {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const child = frame.contentWindow!;
  child.document.body.style.setProperty('--vod-pip-ready', '1');
  const close = vi.spyOn(child, 'close').mockImplementation(() => {});
  const requestWindow = vi.fn().mockResolvedValue(child);
  vi.stubGlobal('documentPictureInPicture', { requestWindow });
  return { child, close, requestWindow };
}

describe('picture-in-picture policy', () => {
  const standard = vi.fn();
  beforeEach(() => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', 'custom');
    Object.defineProperty(document, 'pictureInPictureEnabled', { value: true, configurable: true });
    Object.defineProperty(document, 'exitPictureInPicture', { value: vi.fn(), configurable: true });
    Object.defineProperty(HTMLVideoElement.prototype, 'requestPictureInPicture', {
      value: standard.mockResolvedValue(undefined), configurable: true
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    standard.mockReset();
    Reflect.deleteProperty(document, 'pictureInPictureEnabled');
    Reflect.deleteProperty(document, 'exitPictureInPicture');
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestPictureInPicture');
    document.querySelector('iframe')?.remove();
  });

  it.each(['native', 'custom'])('moves one frame in %s, restores focus on exit and closes on sign-out', async build => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', build);
    const { child, close, requestWindow } = windowFixture();
    const view = render(player());
    const media = video();
    const frame = media.parentElement;
    expect(button()).toHaveAttribute('title', c.pip);
    expect(button().textContent).toBe('');
    expect(button().querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(requestWindow).not.toHaveBeenCalled();
    await open();
    expect(requestWindow).toHaveBeenCalledTimes(1);
    expect(video()).toBeNull();
    expect(child.document.querySelector('video')).toBe(media);
    expect(media.parentElement).toBe(frame);
    expect(child.document.querySelector('.vod-subtitles')?.textContent).toBe('Tiếng Việt');
    expect(child.document.activeElement?.getAttribute('aria-label')).toBe(c.exitPip);
    expect(standard).not.toHaveBeenCalled();
    expect(media.controls).toBe(build === 'native');
    expect(child.document.querySelector(`[aria-label="${c.full}"]`)).toBeNull();
    if (build === 'custom') {
      fireEvent.keyDown(media, { key: 'm' });
      expect(media.muted).toBe(true);
    }
    act(() => {
      child.dispatchEvent(new Event('pagehide'));
    });
    expect(video()).toBe(media);
    expect(button()).toHaveFocus();
    await open();
    view.rerender(player('SIDECAR', 'signedOut'));
    expect(close).toHaveBeenCalledTimes(2);
    expect(child.document.querySelector('video')).toBeNull();
  });

  it.each(['pending', 'failed', 'SIDECAR'] as const)('keeps %s in the player without a readable path', async mode => {
    const { requestWindow } = windowFixture();
    if (mode === 'SIDECAR') vi.stubGlobal('documentPictureInPicture', undefined);
    render(player(mode));
    const media = video();
    await open();
    expect(video()).toBe(media);
    const message = mode === 'pending' ? c.pipPending : mode === 'failed' ? c.pipTextError : c.pipUnavailable;
    expect(screen.getByText(message)).toBeVisible();
    expect(requestWindow).not.toHaveBeenCalled();
    expect(standard).not.toHaveBeenCalled();
  });

  it('asks to leave fullscreen before opening a captioned window', async () => {
    const { requestWindow } = windowFixture();
    render(player());
    Object.defineProperty(document, 'fullscreenElement', { value: video(), configurable: true });
    try {
      await open();
      expect(screen.getByText(c.pipFull)).toBeVisible();
      Reflect.deleteProperty(document, 'fullscreenElement');
      fireEvent(document, new Event('fullscreenchange'));
      expect(screen.queryByText(c.pipFull)).toBeNull();
      expect(requestWindow).not.toHaveBeenCalled();
      expect(standard).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('keeps playback in the page if the request is denied or styling fails', async () => {
    const { child, close, requestWindow } = windowFixture();
    requestWindow.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    render(player());
    const media = video();
    await open();
    expect(screen.getByText(c.pipBlocked)).toBeVisible();
    child.document.body.style.removeProperty('--vod-pip-ready');
    await open();
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByText(c.pipFailed)).toBeVisible();
    expect(video()).toBe(media);
    expect(standard).not.toHaveBeenCalled();
  });

  it('deduplicates rapid requests and closes a late window after disposal', async () => {
    const { requestWindow, close, child } = windowFixture();
    let reply!: () => void;
    requestWindow.mockReturnValue(new Promise(resolve => {
      reply = () => resolve(child);
    }));
    const view = render(player());
    await open();
    await open();
    expect(requestWindow).toHaveBeenCalledOnce();
    view.unmount();
    await act(async () => reply());
    expect(close).toHaveBeenCalledOnce();
    expect(child.document.querySelector('video')).toBeNull();
  });

  it('keeps the frame across an episode handoff and closes it on a failed route', async () => {
    const { child, close, requestWindow } = windowFixture();
    const view = render(player());
    const media = video();
    await open();
    view.rerender(player('SIDECAR', null));
    view.rerender(player('pending', 'loading'));
    view.rerender(player('SIDECAR'));
    expect(child.document.querySelector('video')).toBe(media);
    expect(requestWindow).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    view.rerender(<PlayerFrame title="Phim" userId="viewer" unavailable>Unavailable</PlayerFrame>);
    expect(close).toHaveBeenCalledOnce();
    expect(child.document.querySelector('video')).toBeNull();
  });

  it('returns focus to native video after switching to HARD while in Document PiP', async () => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', 'native');
    windowFixture();
    const view = render(player());
    const media = video();
    await open();
    view.rerender(player('HARD'));
    fireEvent.click(screen.getByRole('button', { name: c.pipReturn }));
    expect(video()).toBe(media);
    expect(screen.queryByRole('button', { name: c.pip })).toBeNull();
    expect(media).toHaveFocus();
  });

  it('uses standard video PiP for HARD even when Document PiP exists', async () => {
    const { requestWindow } = windowFixture();
    render(player('HARD'));
    await open();
    expect(standard).toHaveBeenCalledOnce();
    expect(requestWindow).not.toHaveBeenCalled();
  });

  it.each(['pending', 'failed'] as const)('does not offer a video-only Firefox window for %s text', async mode => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Gecko/20100101 Firefox/159.0');
    render(player(mode));
    expect(video()).toHaveAttribute('disablepictureinpicture');
    await open();
    expect(standard).not.toHaveBeenCalled();
    expect(screen.getByText(mode === 'pending' ? c.pipPending : c.pipTextError)).toBeVisible();
  });

  it('preserves a verified Firefox video PiP path', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Gecko/20100101 Firefox/159.0');
    render(player());
    await open();
    expect(standard).toHaveBeenCalledOnce();
    expect(screen.queryByText(c.pipUnavailable)).toBeNull();
  });

  it.each([false, true])('cancels Auto Next on a child-created control, returned to main: %s', async returned => {
    const { child } = windowFixture();
    render(player());
    const media = video();
    await open();
    const card = child.document.createElement('div');
    const action = child.document.createElement('button');
    card.append(action);
    media.parentElement!.append(card);
    const cancel = vi.fn();
    const stop = watchCountdown({
      video: media, card, cancel, tick: vi.fn(), expire: vi.fn(), announce: vi.fn(), retire: vi.fn()
    });
    try {
      if (returned) fireEvent.click(screen.getByRole('button', { name: c.pipReturn }));
      action.focus();
      fireEvent.keyDown(action, { key: 'Escape', shiftKey: true });
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.keyDown(action, { key: 'Escape' });
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      stop();
      card.remove();
    }
  });

  it('holds a visible countdown across a window change and starts three fresh seconds on return', async () => {
    vi.useFakeTimers();
    windowFixture();
    render(player());
    const expire = vi.fn();
    const stop = watchCountdown({
      video: video(), card: document.querySelector('.vod-subtitles')!, expire,
      tick: vi.fn(), cancel: vi.fn(), announce: vi.fn(), retire: vi.fn()
    });
    act(() => {
      vi.advanceTimersByTime(2300);
    });
    await open();
    act(() => {
      vi.advanceTimersByTime(4200);
    });
    expect(expire).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: c.pipReturn }));
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(expire).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(expire).toHaveBeenCalledOnce();
    stop();
  });
});
