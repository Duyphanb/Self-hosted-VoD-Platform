import { AutoNextToggle } from './AutoNextToggle';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { controls as c } from '../../strings/playerControls';
import { formatPlaybackPosition as clock } from '../progress/playbackTime';
import { playerKey, qualityLabel } from './playerKeys';
import { PlayerMenu } from './PlayerMenu';
import { PlayerIcon } from './PlayerIcon';
import { rates } from './preferences';
import { Timeline } from './Timeline';
import { useDisplay } from './useDisplay';
import { useBarVisibility } from './useBarVisibility';

interface Props {
  media: RefObject<HTMLVideoElement>;
  root: RefObject<HTMLDivElement>;
  series?: boolean;
  ready: boolean;
  theater: boolean;
  toggleTheater(): void;
  announce(text: string): void;
}

function changeMedia(video: HTMLVideoElement, changes: Partial<HTMLVideoElement>) {
  Object.assign(video, changes);
}

function rateText(value: number) {
  return String(value).replace('.', ',') + 'x';
}

function snapshot(v: HTMLVideoElement) {
  return {
    canPip: document.pictureInPictureEnabled && typeof v.requestPictureInPicture === 'function'
      && typeof document.exitPictureInPicture === 'function',
    playing: !v.paused && !v.ended, ended: v.ended, volume: Math.round(v.volume * 100),
    muted: v.muted, speed: rateText(v.playbackRate), quality: qualityLabel(v.videoWidth, v.videoHeight),
    duration: Number.isFinite(v.duration) ? v.duration : 0
  };
}

function useMedia(media: Props['media']) {
  const [state, update] = useState({
    canPip: false, playing: false, ended: false, volume: 100, muted: false, speed: '1x', quality: '', duration: 0
  });
  useEffect(() => {
    const v = media.current!;
    const sync = () => update(snapshot(v));
    const events = ['play', 'pause', 'ended', 'volumechange', 'ratechange', 'resize', 'loadedmetadata',
      'durationchange', 'emptied', 'canplay', 'seeked'];
    events.forEach(name => v.addEventListener(name, sync));
    sync();
    return () => events.forEach(name => v.removeEventListener(name, sync));
  }, [media]);
  return state;
}

export function ControlBar({ series, media, root, ready, theater, toggleTheater, announce }: Props) {
  const { canPip, playing, ended, volume, muted, speed, quality, duration } = useMedia(media);
  const { full, enabled, pip, fullscreen, picture } = useDisplay(root, media);
  useBarVisibility(root, ready && playing);
  const pendingClick = useRef<{ timer: number; at: number }>();
  const touch = useRef(false);
  const skipTimer = useRef<number>();
  const playLabel = ended ? c.replay : playing ? c.pause : c.play;
  const muteLabel = muted ? c.unmute : c.mute;
  const fullLabel = full ? c.exitFull : c.full;
  const pipLabel = pip ? c.exitPip : c.pip;
  const canSeek = ready && duration > 0;

  function seek(seconds: number) {
    if (canSeek) changeMedia(media.current!, { currentTime: Math.max(0, Math.min(duration, seconds)) });
  }

  function setVolume(percent: number) {
    if (ready) changeMedia(media.current!, { volume: Math.min(100, Math.max(0, percent)) / 100 });
  }

  function playback(hotkey = false) {
    if (!ready) return;
    const v = media.current!;
    if (v.paused || v.ended) {
      if (v.ended) seek(0);
      void v.play().then(() => {
        if (hotkey) announce(c.play);
      }).catch(() => announce(c.blocked));
    } else {
      v.pause();
      if (hotkey) announce(c.pause);
    }
  }

  useEffect(() => {
    const frame = root.current!;
    const v = media.current!;
    const press = (event: PointerEvent) => {
      touch.current = event.pointerType === 'touch';
      if (!frame.contains(document.activeElement) || event.target === v) frame.focus({ preventScroll: true });
    };
    const click = (event: MouseEvent) => {
      if (touch.current) {
        frame.dispatchEvent(new Event('vod-touch'));
        return;
      }
      // The OS double-click interval can differ from the player's 300 ms window.
      const first = pendingClick.current;
      if (first) {
        clearTimeout(first.timer);
        pendingClick.current = undefined;
        if (event.timeStamp - first.at <= 300) {
          if (enabled) void fullscreen();
          return;
        }
        // A busy event loop may deliver the next click before the expired timer.
        playback();
      }
      const timer = window.setTimeout(() => {
        pendingClick.current = undefined;
        playback();
      }, 300);
      pendingClick.current = { timer, at: event.timeStamp };
    };
    const keydown = (event: KeyboardEvent) => {
      if (!frame.contains(document.activeElement)) return;
      const key = playerKey(event);
      if (key === 'f' && enabled) {
        void fullscreen().then(result => {
          if (result) announce(result === 'entered' ? c.full : c.exitFull);
        });
      } else if (key === 't' && !full) {
        toggleTheater();
        announce(theater ? c.normal : c.theater);
      } else if (!ready) return;
      else if (key === ' ' || key === 'k') playback(true);
      else if (key === 'm') {
        changeMedia(v, { muted: !v.muted });
        announce(v.muted ? c.mute : c.unmute);
      } else if (key === 'arrowup' || key === 'arrowdown') {
        setVolume(Math.round(v.volume * 100) + (key === 'arrowup' ? 5 : -5));
        announce(`${c.volume} ${Math.round(v.volume * 100)}%`);
      } else if (canSeek && key && ['j', 'l', 'arrowleft', 'arrowright', '0'].includes(key)) {
        seek(key === '0' ? 0 : v.currentTime + (key === 'j' || key === 'arrowleft' ? -10 : 10));
        clearTimeout(skipTimer.current);
        skipTimer.current = window.setTimeout(() => announce(clock(v.currentTime)), 500);
      } else return;
      event.preventDefault();
      frame.dispatchEvent(new Event('vod-key'));
    };
    frame.addEventListener('keydown', keydown);
    frame.addEventListener('pointerdown', press);
    v.addEventListener('click', click);
    return () => {
      frame.removeEventListener('keydown', keydown);
      frame.removeEventListener('pointerdown', press);
      v.removeEventListener('click', click);
    };
  });

  useEffect(() => () => {
    clearTimeout(skipTimer.current);
    clearTimeout(pendingClick.current?.timer);
    pendingClick.current = undefined;
  }, [ready]);

  return (
    <div className="vod-bar">
      <Timeline media={media} duration={canSeek ? duration : 0} seek={seek} />
      <button type="button" aria-label={playLabel} title={playLabel} aria-keyshortcuts="Space K"
        aria-disabled={!ready} onClick={() => playback()}>
        <PlayerIcon name={ended ? 'replay' : playing ? 'pause' : 'play'} />
      </button>
      <button type="button" aria-label={c.back} title={c.back} aria-keyshortcuts="J ArrowLeft"
        aria-disabled={!canSeek} onClick={() => seek(media.current!.currentTime - 10)}>
        <PlayerIcon name="back" />
      </button>
      <button type="button" aria-label={c.forward} title={c.forward} aria-keyshortcuts="L ArrowRight"
        aria-disabled={!canSeek} onClick={() => seek(media.current!.currentTime + 10)}>
        <PlayerIcon name="forward" />
      </button>
      <button type="button" aria-label={muteLabel} title={muteLabel} aria-keyshortcuts="M"
        aria-disabled={!ready} onClick={() => {
          if (ready) changeMedia(media.current!, { muted: !media.current!.muted });
        }}>
        <PlayerIcon name={muted ? 'mute' : 'sound'} />
      </button>
      <input type="range" min="0" max="100" step="5" value={volume} aria-label={c.volume}
        aria-valuetext={volume + '%'} aria-disabled={!ready} aria-keyshortcuts="ArrowUp ArrowDown"
        onPointerDown={event => !ready && event.preventDefault()}
        onKeyDown={event => {
          if (!ready && /^(Arrow|Home|End|Page)/.test(event.key)) event.preventDefault();
        }}
        onChange={event => setVolume(event.target.valueAsNumber)} />
      {series && <AutoNextToggle />}
      <PlayerMenu label={`${c.speed}: ${speed}`} text={speed} options={rates.map(rateText)} disabled={!ready}
        select={i => {
          const v = media.current!;
          changeMedia(v, { defaultPlaybackRate: rates[i], playbackRate: rates[i] });
        }} />
      <PlayerMenu label={`${c.quality}: ${quality || c.unknown}`} text={quality || '–'}
        options={[quality]} hint={c.only} disabled={!ready || !quality} />
      {canPip && (
        <button type="button" aria-label={pipLabel} title={pipLabel} aria-disabled={!ready}
          onClick={() => ready && void picture()}><PlayerIcon name="pip" /></button>
      )}
      <button type="button" aria-label={c.theater} title={c.theater} aria-keyshortcuts="T"
        aria-pressed={theater} aria-disabled={full} onClick={() => !full && toggleTheater()}>
        <PlayerIcon name="theater" />
      </button>
      {enabled && (
        <button type="button" aria-label={fullLabel} title={fullLabel} aria-keyshortcuts="F"
          onClick={fullscreen}><PlayerIcon name={full ? 'exit' : 'full'} /></button>
      )}
    </div>
  );
}
