import { act, fireEvent, render, screen } from '@testing-library/react';
import { useContext, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controls as c } from '../../strings/playerControls';
import { FrameContext, type Phase } from './frameContext';
import { PlayerFrame } from './PlayerFrame';
import { qualityLabel } from './playerKeys';
import { preferenceKey, readPreferences, writePreference } from './preferences';

function Session({ phase }: { phase: Phase }) {
  const { setPhase, prefs, prepareMedia, videoRef } = useContext(FrameContext)!;
  useLayoutEffect(() => setPhase(phase), [phase, setPhase]);
  return <button onClick={() => {
    document.title = JSON.stringify(prefs.current);
    prepareMedia(videoRef.current!);
  }}>Read</button>;
}

function player(phase: Phase) {
  return (
    <>
      <input aria-label="outside" />
      <PlayerFrame title="Movie" userId="one" focusOnReady>
        <Session phase={phase} />
      </PlayerFrame>
    </>
  );
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const video = () => document.querySelector('video')!;
const frame = () => screen.getByRole('group', { name: 'Movie' });

describe('player controls', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', 'custom');
    localStorage.removeItem(preferenceKey);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.removeItem(preferenceKey);
    document.title = '';
  });

  it.each([null, 'loading', 'networkError', 'unavailable', 'unsupported'] as const)(
    'keeps disabled controls inert before playback (%s)', phase => {
      render(player(phase));
      expect(frame()).not.toHaveFocus();
      for (const name of [c.play, c.back, c.forward, c.mute, /Tốc độ/, /Chất lượng/]) {
        const control = button(name);
        expect(control).toHaveAttribute('aria-disabled', 'true');
        control.focus();
        fireEvent.click(control);
        expect(control).toHaveFocus();
        expect(fireEvent.keyDown(control, { key: 'm' })).toBe(true);
      }
      expect(video().muted).toBe(false);
      expect(video().currentTime).toBe(0);
      expect(screen.queryByRole('menu')).toBeNull();
      fireEvent.click(button(c.theater));
      expect(button(c.theater)).toHaveAttribute('aria-pressed', 'true');
    }
  );

  it('announces theater during loading without replacing the loading message', () => {
    render(<PlayerFrame title="Movie" userId="one" loadingLabel="Loading"><Session phase={null} /></PlayerFrame>);
    frame().focus();
    fireEvent.keyDown(frame(), { key: 't' });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(screen.getByRole('status')).toHaveTextContent(c.theater);
  });

  it('focuses once, leaves fields and modal controls alone and restores hotkeys on re-entry', () => {
    const view = render(player('loading'));
    view.rerender(player('ready'));
    expect(frame()).toHaveFocus();
    for (const guard of [{ isComposing: true }, { repeat: true }, { altKey: true }, { ctrlKey: true },
      { shiftKey: true }, { metaKey: true }, { key: 'Process' }]) {
      expect(fireEvent.keyDown(frame(), { key: 'm', ...guard })).toBe(true);
    }
    for (const role of ['textbox', 'combobox', 'searchbox', 'spinbutton', 'dialog', 'menu', 'listbox',
      'menubar', 'alertdialog']) {
      const target = document.createElement('button');
      target.setAttribute('role', role);
      frame().append(target);
      target.focus();
      expect(fireEvent.keyDown(target, { key: 'm' })).toBe(true);
      target.remove();
    }
    frame().focus();
    frame().setAttribute('aria-modal', 'true');
    expect(fireEvent.keyDown(frame(), { key: 'm' })).toBe(true);
    frame().removeAttribute('aria-modal');
    expect(video().muted).toBe(false);
    expect(fireEvent.keyDown(frame(), { key: 'M' })).toBe(false);
    expect(video().muted).toBe(true);
    const outside = screen.getByLabelText('outside');
    outside.focus();
    view.rerender(player('loading'));
    view.rerender(player('ready'));
    expect(outside).toHaveFocus();
    expect(fireEvent.keyDown(outside, { key: 'm' })).toBe(true);
    fireEvent.pointerDown(video());
    expect(frame()).toHaveFocus();
  });

  it('does not take focus from an earlier choice and keeps menu keyboard focus local', () => {
    const view = render(player('loading'));
    const outside = screen.getByLabelText('outside');
    outside.focus();
    view.rerender(player('ready'));
    expect(outside).toHaveFocus();
    const speed = button(/Tốc độ/);
    fireEvent.keyDown(speed, { key: 'ArrowUp' });
    const last = screen.getByText('2x');
    expect(last).toHaveFocus();
    for (const guard of [{ ctrlKey: true }, { altKey: true }, { metaKey: true },
      { shiftKey: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(last, { key: 'Home', ...guard })).toBe(true);
      expect(last).toHaveFocus();
    }
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByText('0,5x')).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(speed).toHaveFocus();
    fireEvent.click(speed);
    fireEvent.click(screen.getByText('1,5x'));
    expect(video().playbackRate).toBe(1.5);
    expect(video().defaultPlaybackRate).toBe(1.5);
    expect(screen.queryByRole('button', { name: 'Phím tắt' })).toBeNull();
    expect(speed).toHaveFocus();
  });

  it('draws separate ranges, clamps skips, supports zero and shows the keyboard tooltip', () => {
    render(player('ready'));
    const v = video();
    Object.defineProperties(v, {
      duration: { value: 80 },
      buffered: { value: { length: 2, start: (i: number) => i * 40, end: (i: number) => i * 40 + 10 } }
    });
    fireEvent.durationChange(v);
    expect(frame().querySelectorAll('.vod-track i')).toHaveLength(2);
    v.currentTime = 79;
    fireEvent.keyDown(frame(), { key: 'l', repeat: true });
    expect(v.currentTime).toBe(80);
    fireEvent.keyDown(frame(), { key: '0' });
    expect(v.currentTime).toBe(0);
    const slider = screen.getByRole('slider', { name: c.seek });
    act(() => slider.focus());
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(v.currentTime).toBe(60);
  });

  it('uses the frame for fullscreen, follows its events and leaves T inactive there', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    try {
      render(player('ready'));
      const request = vi.fn().mockRejectedValueOnce(new Error('denied'));
      frame().requestFullscreen = request;
      await act(async () => {
        fireEvent.keyDown(frame(), { key: 'f' });
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(frame()).toHaveFocus();
      expect(button(c.full)).toBeInTheDocument();
      Object.defineProperty(document, 'fullscreenElement', { value: frame(), configurable: true });
      fireEvent(document, new Event('fullscreenchange'));
      expect(button(c.exitFull)).toBeInTheDocument();
      expect(fireEvent.keyDown(frame(), { key: 't' })).toBe(true);
      expect(button(c.theater)).toHaveAttribute('aria-disabled', 'true');
    } finally {
      Reflect.deleteProperty(document, 'fullscreenEnabled');
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('closes the menu and restores focus when the browser consumes Escape to leave fullscreen', () => {
    render(player('ready'));
    const speed = button(/Tốc độ/);
    Object.defineProperty(document, 'fullscreenElement', { value: frame(), configurable: true });
    try {
      fireEvent(document, new Event('fullscreenchange'));
      fireEvent.click(speed);
      expect(screen.getByRole('menu')).toContainElement(document.activeElement as HTMLElement);
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
    fireEvent(document, new Event('fullscreenchange'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(speed).toHaveFocus();
  });

  it('restores the speed trigger if a fatal error interrupts its menu', () => {
    const view = render(player('ready'));
    const speed = button(/Tốc độ/);
    fireEvent.click(speed);
    expect(screen.getByRole('menu')).toContainElement(document.activeElement as HTMLElement);
    view.rerender(player('networkError'));
    expect(speed).toHaveFocus();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(speed).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the pending single click through media events and cancels it on double click', () => {
    vi.useFakeTimers();
    render(player('ready'));
    const play = vi.spyOn(video(), 'play').mockResolvedValue(undefined);
    fireEvent.click(video(), { detail: 1 });
    fireEvent.volumeChange(video());
    act(() => vi.advanceTimersByTime(299));
    expect(play).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(play).toHaveBeenCalledTimes(1);
    fireEvent.click(video(), { detail: 1 });
    act(() => vi.advanceTimersByTime(240));
    fireEvent.click(video(), { detail: 2 });
    fireEvent.doubleClick(video());
    act(() => vi.advanceTimersByTime(510));
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('double click toggles fullscreen without changing paused=%s', paused => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    try {
      render(player('ready'));
      const request = vi.fn().mockResolvedValue(undefined);
      frame().requestFullscreen = request;
      Object.defineProperty(video(), 'paused', { value: paused });
      const play = vi.spyOn(video(), 'play').mockResolvedValue(undefined);
      const pause = vi.spyOn(video(), 'pause').mockImplementation(() => undefined);
      fireEvent.click(video(), { detail: 1 });
      act(() => vi.advanceTimersByTime(250));
      // A short OS double-click window can produce two detail=1 clicks and no dblclick.
      fireEvent.click(video(), { detail: 1 });
      act(() => vi.advanceTimersByTime(500));
      expect(request).toHaveBeenCalledTimes(1);
      expect(play).not.toHaveBeenCalled();
      expect(pause).not.toHaveBeenCalled();
      fireEvent.click(video(), { detail: 1 });
      act(() => vi.advanceTimersByTime(350));
      fireEvent.click(video(), { detail: 2 });
      fireEvent.doubleClick(video());
      act(() => vi.advanceTimersByTime(350));
      expect(request).toHaveBeenCalledTimes(1);
      expect(paused ? play : pause).toHaveBeenCalledTimes(2);
    } finally {
      Reflect.deleteProperty(document, 'fullscreenEnabled');
    }
  });

  it('keeps PiP on the same element and exits both display modes on identity loss', () => {
    Object.defineProperty(document, 'pictureInPictureEnabled', { value: true, configurable: true });
    const exit = vi.fn().mockResolvedValue(undefined);
    const leave = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document, 'exitPictureInPicture', { value: exit, configurable: true });
    Object.defineProperty(document, 'exitFullscreen', { value: leave, configurable: true });
    try {
      const view = render(player('ready'));
      const element = video();
      const request = vi.fn().mockResolvedValue(undefined);
      expect(screen.queryByRole('button', { name: c.pip })).toBeNull();
      element.requestPictureInPicture = request;
      fireEvent.canPlay(element);
      fireEvent.click(button(c.pip));
      expect(request).toHaveBeenCalledTimes(1);
      Object.defineProperty(document, 'pictureInPictureElement', { value: element, configurable: true });
      Object.defineProperty(document, 'fullscreenElement', { value: frame(), configurable: true });
      fireEvent(element, new Event('enterpictureinpicture'));
      expect(button(c.exitPip)).toBeInTheDocument();
      view.rerender(player('signedOut'));
      expect(exit).toHaveBeenCalledTimes(1);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('slider')).toBeNull();
    } finally {
      for (const key of ['pictureInPictureEnabled', 'pictureInPictureElement', 'exitPictureInPicture',
        'exitFullscreen', 'fullscreenElement']) Reflect.deleteProperty(document, key);
    }
  });

  it('leaves standard native video fullscreen on identity loss', () => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', 'native');
    const view = render(player('ready'));
    const exit = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document, 'exitFullscreen', { value: exit, configurable: true });
    Object.defineProperty(document, 'fullscreenElement', { value: video(), configurable: true });
    try {
      expect(video()).toHaveAttribute('controls');
      view.rerender(player('accountChanged'));
      expect(exit).toHaveBeenCalledTimes(1);
      expect(video()).not.toHaveAttribute('controls');
    } finally {
      Reflect.deleteProperty(document, 'exitFullscreen');
      Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('does not hide a focused control', () => {
    vi.useFakeTimers();
    render(player('ready'));
    Object.defineProperty(video(), 'paused', { value: false });
    fireEvent.play(video());
    button(c.mute).focus();
    act(() => vi.advanceTimersByTime(3100));
    expect(frame()).not.toHaveClass('vod-idle');
    frame().focus();
    act(() => vi.advanceTimersByTime(3100));
    expect(frame()).toHaveClass('vod-idle');
  });

  it('keeps a newer volume from another tab when the native volume is between steps', () => {
    vi.stubEnv('VITE_PLAYER_CONTROLS', 'native');
    render(player('ready'));
    const v = video();
    v.volume = 0.83;
    fireEvent.volumeChange(v);
    expect(readPreferences('one').volume).toBe(0.85);
    writePreference('one', 'volume', 0.4);
    fireEvent(window, new StorageEvent('storage', { key: preferenceKey }));
    v.muted = true;
    fireEvent.volumeChange(v);
    expect(readPreferences('one')).toMatchObject({ volume: 0.4, muted: true });
    expect(v.volume).toBe(0.83);
    v.volume = 0.85;
    fireEvent.volumeChange(v);
    expect(readPreferences('one').volume).toBe(0.85);
    v.volume = 0.83;
    fireEvent.volumeChange(v);
    writePreference('one', 'volume', 0.4);
    fireEvent.click(button('Read'));
    expect(v.volume).toBe(0.85);
    fireEvent.volumeChange(v);
    expect(readPreferences('one').volume).toBe(0.4);
  });

  it('applies only Auto Next across tabs and merges other fields from storage', () => {
    render(player('ready'));
    writePreference('one', 'autoNext', false);
    writePreference('one', 'volume', 0.4);
    writePreference('one', 'playbackRate', 2);
    fireEvent(window, new StorageEvent('storage', { key: preferenceKey }));
    fireEvent.click(button('Read'));
    expect(JSON.parse(document.title)).toMatchObject({ autoNext: false, volume: 1, playbackRate: 1 });
    fireEvent.click(button(c.theater));
    expect(readPreferences('one')).toMatchObject({ theater: true, volume: 0.4, playbackRate: 2 });
    expect(readPreferences('two').theater).toBe(false);
  });

  it('validates each field, evicts older records and survives blocked storage', () => {
    localStorage.setItem(preferenceKey, JSON.stringify({ version: 1, users: {
      one: { volume: 0.53, muted: 'true', autoNext: false, playbackRate: 9, theater: true }
    } }));
    expect(readPreferences('one')).toEqual({
      volume: 0.55, muted: false, autoNext: false, playbackRate: 1, theater: true
    });
    vi.spyOn(Date, 'now').mockReturnValueOnce(1);
    writePreference('one', 'autoNext', true);
    expect(JSON.parse(localStorage.getItem(preferenceKey)!).users.one.volume).toBe(0.53);
    for (let i = 0; i < 10; i++) writePreference(String(i), 'muted', true);
    expect(readPreferences('one').theater).toBe(false);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    writePreference('two', 'volume', 0.2);
    expect(readPreferences('two').volume).toBe(0.2);
  });
});

it.each([[0, 0, ''], [1920, 800, '1080p'], [1080, 1920, '1080p'], [1000, 560, '562p'],
  [1059, 1059, '1080p'], [1058, 1058, '1058p'], [1101, 1101, '1080p'], [1102, 1102, '1102p'],
  [1916, 1036, '1080p'], [320, 180, '180p']] as const)('labels %s x %s', (width, height, expected) => {
  expect(qualityLabel(width, height)).toBe(expected);
});
