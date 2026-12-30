import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { vietnameseStrings as strings } from '../../strings/vi';
import { FrameContext, type Phase } from './frameContext';
import {
  applyPreferences, autoNextDisabledInSnapshot, preferenceKey, readPreferences, writePreference
} from './preferences';
import { ControlBar } from './ControlBar';
import { createPortal } from 'react-dom';
import { controls as c } from '../../strings/playerControls';
import { usePictureInPicture } from './usePictureInPicture';
import { PlayerIcon } from './PlayerIcon';
import './player.css';
import './pictureInPicture.css';

interface FrameProps {
  title: string;
  userId: string;
  children: ReactNode;
  series?: boolean;
  focusOnReady?: boolean;
  announcement?: string;
  loadingLabel?: string;
  unavailable?: boolean;
}

function mediaValues({ volume, muted, playbackRate }: HTMLVideoElement) {
  return { volume, muted, playbackRate };
}

export function PlayerFrame(props: FrameProps) {
  const { title, userId, children, focusOnReady, announcement, loadingLabel } = props;
  const custom = import.meta.env.VITE_PLAYER_CONTROLS === 'custom';
  const root = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [initial] = useState(() => readPreferences(userId));
  const prefs = useRef(initial);
  const [phase, setPhase] = useState<Phase>(null);
  const observed = useRef<ReturnType<typeof mediaValues>>();
  const prepareMedia = useCallback((video: HTMLVideoElement) => {
    applyPreferences(video, prefs.current);
    // Restore before each source without writing another tab's settings back on queued media events.
    observed.current = mediaValues(video);
  }, []);
  const advancesRef = useRef(0);
  const [autoNext, setAutoNext] = useState(initial.autoNext);
  const applyAutoNext = useCallback((enabled: boolean, disabledInEvent = false) => {
    prefs.current = { ...prefs.current, autoNext: enabled };
    setAutoNext(enabled);
    // Retire even an off/on pair batched into a single render.
    if (!enabled || disabledInEvent) videoRef.current?.dispatchEvent(new Event('vod-auto-off'));
  }, []);
  const toggleAutoNext = useCallback(() => {
    applyAutoNext(writePreference(userId, 'autoNext', !prefs.current.autoNext));
  }, [applyAutoNext, userId]);
  const [theater, setTheater] = useState(initial.theater);
  const [message, announce] = useState('');
  const ready = phase === 'ready';
  // A keyed session can briefly have no phase between two episodes in the same frame.
  const unavailable = !!props.unavailable || (phase !== null && phase !== 'loading' && !ready);
  const {
    home, host, button, child, notice, toggle, setCaptions, needsText, disableStandard, offer, label
  } = usePictureInPicture(videoRef, ready, unavailable);
  const context = useMemo(() => ({
    setCaptions, inDocumentPip: !!child,
    videoRef, prefs, prepareMedia, setPhase, advancesRef, announce, autoNext, toggleAutoNext, custom
  }), [prepareMedia, autoNext, toggleAutoNext, custom, setCaptions, child]);
  const statusKey = loadingLabel || announcement || phase;
  const [previousPhase, remember] = useState(statusKey);
  if (statusKey !== previousPhase) {
    remember(statusKey);
    announce('');
  }
  const entered = useRef(false);
  const lost = phase === 'signedOut' || phase === 'accountChanged' || phase === 'sessionEnded';

  useLayoutEffect(() => {
    const video = videoRef.current!;
    if (lost) return;
    // Native volume can sit between two stored steps. Compare actual media values so an
    // unrelated mute or rate event cannot replay a rounded value over another tab's edit.
    observed.current = mediaValues(video);
    const change = () => {
      const previous = observed.current;
      observed.current = mediaValues(video);
      for (const key of ['volume', 'muted', 'playbackRate'] as const) {
        const value = video[key];
        if (previous?.[key] === value) continue;
        const saved = writePreference(userId, key, value);
        prefs.current = { ...prefs.current, [key]: saved };
      }
      if (video.defaultPlaybackRate !== video.playbackRate) video.defaultPlaybackRate = video.playbackRate;
    };
    const sync = (event: StorageEvent) => {
      if (event.key === preferenceKey || event.key === null) {
        // A later write can already be visible by the time the off event arrives.
        applyAutoNext(readPreferences(userId).autoNext, autoNextDisabledInSnapshot(userId, event.newValue));
      }
    };
    window.addEventListener('storage', sync);
    video.addEventListener('volumechange', change);
    video.addEventListener('ratechange', change);
    return () => {
      window.removeEventListener('storage', sync);
      video.removeEventListener('volumechange', change);
      video.removeEventListener('ratechange', change);
      if (document.fullscreenElement === video) void document.exitFullscreen().catch(() => {});
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {});
    };
  }, [userId, lost, applyAutoNext]);

  useEffect(() => {
    const reset = () => {
      advancesRef.current = 0;
    };
    const events = ['pointerdown', 'click', 'keydown', 'wheel'];
    events.forEach(name => document.addEventListener(name, reset, true));
    const pipDocument = child?.document;
    events.forEach(name => pipDocument?.addEventListener(name, reset, true));
    return () => {
      events.forEach(name => document.removeEventListener(name, reset, true));
      events.forEach(name => pipDocument?.removeEventListener(name, reset, true));
    };
  }, [child]);

  useEffect(() => {
    const frame = root.current!;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !frame.contains(event.target)) {
        entered.current = true;
        if (frame.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, []);

  useEffect(() => {
    if (!ready || entered.current || !focusOnReady || !custom) return;
    entered.current = true;
    const active = document.activeElement;
    if (active === document.body || active?.matches('main,[data-route-focus]')) {
      root.current?.focus({ preventScroll: true });
    }
  }, [ready, custom, focusOnReady]);

  const picture = offer && !lost && (custom || needsText || child) && (
    <button type="button" className="vod-picture" ref={button} aria-label={label}
      title={label} aria-disabled={!ready && !child} onClick={() => void toggle()}>
      <PlayerIcon name="pip" />
    </button>
  );

  return (
    <FrameContext.Provider value={context}>
      <div ref={home} className="contents" />
      {child && <div className="vod-return">
        <p>{c.pipPlaying}</p>
        <button type="button" onClick={() => void toggle()}>{c.pipReturn}</button>
      </div>}
      {createPortal(
        <div ref={root} role="group" tabIndex={-1} aria-label={custom ? title : undefined}
          className={`vod-frame ${phase === 'ready' || phase === 'loading' ? 'vod-media' : 'vod-notice'}
            ${custom && theater ? 'vod-wide' : ''}`}>
          <video ref={videoRef} tabIndex={custom ? -1 : 0} controls={!custom && !lost} playsInline
            disablePictureInPicture={disableStandard} preload="auto"
            aria-label={custom ? undefined : title} hidden={!ready && phase !== 'loading'} />
          <div className="vod-content">
            {children}
            <div className={loadingLabel ? 'vod-placeholder' : 'contents'}>
              {loadingLabel && <h1 className="text-3xl font-semibold text-white">{strings.layout.watch}</h1>}
              <p role="status" data-player-status
                className={loadingLabel ? undefined : phase === 'loading' ? 'vod-loading' : 'sr-only'}>
                {loadingLabel || announcement || (phase === 'loading' ? strings.player.loadingVideo : '')}
                <span className="sr-only">{message}</span>
              </p>
            </div>
          </div>
          {!custom && picture}
          {notice && <p className="vod-pip-notice" role="status">{notice}</p>}
          {custom && !lost && (
            <ControlBar series={props.series} root={root} media={videoRef} ready={ready} theater={theater}
              picture={picture} inDocumentPip={!!child} announce={announce}
              toggleTheater={() => {
                prefs.current = { ...prefs.current, theater: !theater };
                writePreference(userId, 'theater', !theater);
                setTheater(!theater);
              }} />
          )}
        </div>, host)}
    </FrameContext.Provider>
  );
}
