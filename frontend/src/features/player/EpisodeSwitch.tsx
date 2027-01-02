import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { controls as c } from '../../strings/playerControls';
import { AutoNextToggle } from './AutoNextToggle';
import { fullscreenElement, watchCountdown } from './autoNext';
import { primaryButtonClass, secondaryButtonClass } from '../../components/buttonStyles';
import { ApiRequestError, type AuthenticationSnapshot } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { getMovie } from '../movies/moviesApi';
import { refreshEpisodes } from '../movies/seriesApi';
import { grantStart } from './episodeStart';
import { FrameContext } from './frameContext';
import { fetchPlaybackInfo, samePlayback, type PlaybackInfo } from './playbackApi';
import type { ProgressSaver } from './progressSaver';

const t = strings.series;

type Mode = 'manual' | 'countdown' | 'question';

interface Props {
  slot?: HTMLDivElement | null;
  info: PlaybackInfo;
  allowAutomatic: boolean;
  updateNavigation: (info: PlaybackInfo | null) => void;
  identity: AuthenticationSnapshot;
  saver: ProgressSaver;
  pending: MutableRefObject<boolean>;
}

export function EpisodeSwitch({ info, allowAutomatic, updateNavigation, identity, saver, pending, slot }: Props) {
  const { videoRef, custom, prefs, advancesRef, announce, inDocumentPip, autoNext } = useContext(FrameContext)!;
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [next, setNext] = useState(info.nextEpisode);
  const [unavailable, setUnavailable] = useState(info.nextEpisodeUnavailable);
  const [ended, setEnded] = useState(false);
  const [manualEnd, setManualEnd] = useState(false);
  const [startedAuto, setStartedAuto] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const request = useRef<{ controller: AbortController; automatic: boolean }>();
  const [mode, setMode] = useState<Mode>('manual');
  const [seconds, tick] = useState(3);
  const atEnd = useRef(false);
  const [rechecked, setRechecked] = useState(false);
  const cache = useQueryClient();
  const card = useRef<HTMLDivElement>(null);
  const manualPlay = useRef<HTMLButtonElement>(null);
  const followAction = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);

  useLayoutEffect(() => {
    const update = () => {
      followAction.current = !!card.current?.contains(card.current.ownerDocument.activeElement);
      const element = fullscreenElement();
      setFullscreen(!!element && element === videoRef.current?.parentElement);
    };
    update();
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    return () => {
      document.removeEventListener('fullscreenchange', update);
      document.removeEventListener('webkitfullscreenchange', update);
    };
  }, [videoRef]);

  const retire = useCallback((onlyAutomatic = false) => {
    if (onlyAutomatic && !request.current?.automatic) return;
    request.current?.controller.abort();
    request.current = undefined;
  }, []);

  const dismiss = useCallback(() => {
    retire(true);
    followAction.current = !!card.current?.contains(card.current.ownerDocument.activeElement);
    setMode('manual');
  }, [retire]);

  useLayoutEffect(() => {
    const video = videoRef.current!;
    const root = video.parentElement!;
    const invalidate = () => {
      retire();
      dismiss();
    };
    video.addEventListener('vod-navigation-stale', invalidate);
    video.addEventListener('vod-source-check', invalidate);
    video.addEventListener('vod-auto-off', dismiss);
    return () => {
      video.removeEventListener('vod-auto-off', dismiss);
      video.removeEventListener('vod-navigation-stale', invalidate);
      video.removeEventListener('vod-source-check', invalidate);
      retire();
      // A fatal error or asset replacement removes the entire card before its next layout effect.
      if (root.querySelector('.vod-end')?.contains(root.ownerDocument.activeElement)) {
        root.focus({ preventScroll: true });
      }
    };
  }, [dismiss, retire, videoRef]);

  useLayoutEffect(() => {
    if (atEnd.current) dismiss();
    return () => retire();
  }, [location.key, dismiss, retire]);

  // Moving the action between the portal and the frame replaces its DOM node.
  // Only follow an already focused button, never take focus from the list or controls.
  useLayoutEffect(() => {
    const doc = videoRef.current?.ownerDocument;
    if (followAction.current && doc && doc.activeElement === doc.body) {
      const target = card.current?.querySelector('button') ?? videoRef.current?.parentElement;
      target?.focus({ preventScroll: true });
    }
    followAction.current = false;
  }, [ended, fullscreen, mode, videoRef]);

  useEffect(() => {
    const video = videoRef.current!;
    let live = true;
    function start() {
      if (!pending.current) return;
      pending.current = false;
      void video.play().catch(() => {
        if (live && video.paused) setBlocked(true);
      });
    }
    function cancel() {
      pending.current = false;
      retire();
      atEnd.current = false;
      setMode('manual');
      if (manualPlay.current && manualPlay.current === video.ownerDocument.activeElement) {
        video.parentElement?.focus({ preventScroll: true });
      }
      followAction.current = !!card.current?.contains(card.current.ownerDocument.activeElement);
      setEnded(false);
      setFinished(false);
      setBlocked(false);
      setFailed(false);
    }
    function seek() {
      // Hls.js itself positions a resumed source before the first canplay.
      if (pending.current && info.resumeSeconds && Math.abs(video.currentTime - info.resumeSeconds) < 1) return;
      cancel();
    }

    video.addEventListener('canplay', start);
    video.addEventListener('play', cancel);
    video.addEventListener('pause', cancel);
    video.addEventListener('seeking', seek);
    window.addEventListener('pagehide', cancel);
    return () => {
      live = false;
      video.removeEventListener('canplay', start);
      video.removeEventListener('play', cancel);
      video.removeEventListener('pause', cancel);
      video.removeEventListener('seeking', seek);
      window.removeEventListener('pagehide', cancel);
    };
  }, [videoRef, pending, info.resumeSeconds, retire]);

  useLayoutEffect(() => {
    const video = videoRef.current!;
    function end(event: Event) {
      if (atEnd.current) return;
      const natural = (event as CustomEvent<{ natural: boolean }>).detail?.natural;
      setManualEnd(!natural);
      atEnd.current = true;
      followAction.current = !!card.current?.contains(card.current.ownerDocument.activeElement);
      setEnded(true);
      setStartedAuto(prefs.current.autoNext);
      if (!natural || !allowAutomatic || !next || !prefs.current.autoNext || request.current || failed) return;
      tick(3);
      setMode(advancesRef.current >= 3 ? 'question' : 'countdown');
    }
    video.addEventListener('vod-ended', end);
    return () => video.removeEventListener('vod-ended', end);
  }, [advancesRef, allowAutomatic, failed, next, prefs, videoRef]);

  useEffect(() => {
    if (!ended || next || unavailable) return;
    const read = new AbortController();
    // The run queued its ended save in the same event dispatch, before this effect.
    void saver.whenIdle().then(async () => {
      if (read.signal.aborted) return;
      const detail = await getMovie(client, info.titleId, read.signal, identity);
      if (!read.signal.aborted && detail.playableEpisodeCount
        && detail.playableEpisodeCount === detail.completedPlayableEpisodeCount) setFinished(true);
    }).catch(() => { /* A missing or incomplete read proves nothing. */ });
    return () => read.abort();
  }, [client, ended, identity, info.titleId, next, saver, unavailable]);

  async function advance(canSwitch?: () => boolean) {
    if (!next || request.current) return;
    videoRef.current?.dispatchEvent(new Event('vod-switch-check'));
    const controller = new AbortController();
    request.current = { controller, automatic: !!canSwitch };
    if (!canSwitch) dismiss();
    const root = videoRef.current!.parentElement!;
    const restoreFocus = () => {
      const active = root.ownerDocument.activeElement;
      if (card.current?.contains(active) || active === root.ownerDocument.body
        || (fullscreenElement() === root && !root.contains(active))) {
        root.focus({ preventScroll: true });
      }
    };
    const active = () => {
      const current = client.getAuthenticationSnapshot();
      return !controller.signal.aborted && current?.generation === identity.generation
        && current.userId === identity.userId && (!canSwitch || (prefs.current.autoNext && canSwitch()));
    };
    try {
      const fresh = await fetchPlaybackInfo(client, info.episodeId, controller.signal, identity);
      if (!active()) return;
      setFailed(false);
      if (fresh.titleId !== info.titleId) {
        updateNavigation(fresh);
        setNext(null);
        setUnavailable(true);
        restoreFocus();
        return;
      }
      if (fresh.nextEpisode?.episodeId !== next.episodeId) {
        updateNavigation(fresh);
        void refreshEpisodes(cache, info.titleId);
        setRechecked(true);
        if (!fresh.nextEpisode) restoreFocus();
        setNext(fresh.nextEpisode);
        setUnavailable(fresh.nextEpisodeUnavailable);
        return;
      }
      if (canSwitch && (!samePlayback(fresh, info) || fresh.markerRevision !== info.markerRevision)) {
        updateNavigation(fresh);
        return;
      }
      restoreFocus();
      if (!active()) return;
      advancesRef.current = canSwitch ? advancesRef.current + 1 : 0;
      const nonce = grantStart(next.episodeId, identity);
      void navigate('/watch/' + next.episodeId, { state: { playerAutoStart: nonce } });
      return;
    } catch (error) {
      if (!active()) return;
      if (error instanceof ApiRequestError && [401, 403, 404, 409].includes(error.status)) {
        updateNavigation(null);
        restoreFocus();
        setFailed(false);
        void refreshEpisodes(cache, info.titleId);
        setNext(null);
        setUnavailable(true);
      } else {
        setFailed(true);
      }
    } finally {
      if (controller === request.current?.controller) {
        request.current = undefined;
        if (canSwitch) setMode('manual');
      }
    }
  }

  const latestAdvance = useRef(advance);
  useLayoutEffect(() => {
    latestAdvance.current = advance;
  });

  useLayoutEffect(() => {
    if (mode === 'question') {
      announce(c.watching);
      return () => announce('');
    }
    if (mode !== 'countdown' || !next) return;
    const stop = watchCountdown({
      video: videoRef.current!,
      card: card.current!,
      announce: visible => announce(visible ? c.countdown(next.displayLabel) : ''),
      tick,
      cancel: dismiss,
      expire: check => void latestAdvance.current(check),
      retire: () => retire(true)
    });
    return () => {
      stop();
      announce('');
    };
  }, [mode, next, videoRef, announce, dismiss, retire]);

  if (blocked) return <div className="vod-end vod-blocked-start">
    <span role="status">{t.playBlocked}</span>
    <button ref={manualPlay} type="button" className={primaryButtonClass}
      onClick={() => void videoRef.current?.play().catch(() => setBlocked(true))}>{t.play}</button>
  </div>;
  if (!next && !ended && !unavailable && !rechecked) return null;
  const countdown = mode === 'countdown';
  const asking = mode === 'question';
  const label = next && strings.library.episode(next.displayLabel);
  const prompt = inDocumentPip && countdown ? c.pipHold
    : asking ? c.watching : countdown && next ? c.countdown(next.displayLabel) : label;
  const actionName = asking ? c.continue : countdown ? c.now : ended ? t.next : t.next + ' · ' + label;
  const action = <div ref={card} role="group" aria-label={t.next} className={ended ? 'vod-end' : 'vod-next'}>
    {failed || unavailable || !next ? (
      <span role="status">{failed ? t.retry : unavailable ? t.blocked : finished ? t.finished : t.latest}</span>
    ) : ended && (
      <div className="flex items-center justify-center gap-3 font-semibold">
        {countdown && !inDocumentPip && <span className="text-3xl tabular-nums text-accent" aria-hidden="true">{seconds}</span>}
        <span>{prompt}</span>
      </div>
    )}
    {next && <div className="flex flex-wrap items-center justify-center gap-2">
      <button type="button" className={ended || fullscreen ? primaryButtonClass
        : 'min-h-11 rounded-control px-2 font-semibold text-accent hover:bg-selected-bg hover:underline'}
        onClick={() => void advance()}>
        {failed ? strings.common.retry : actionName}
      </button>
      {(asking || countdown) && <button type="button" className={secondaryButtonClass} onClick={dismiss}>
        {asking ? c.stop : c.cancel}
      </button>}
    </div>}
    {ended && next && mode === 'manual' && <>
      {!failed && <span className="text-sm">{!autoNext ? c.disabled : startedAuto ? c.cancelled : c.enabledLater}</span>}
      {custom && <AutoNextToggle future />}
    </>}
    {ended && manualEnd && <button type="button" className={secondaryButtonClass} onClick={() => {
      const video = videoRef.current!;
      video.parentElement?.focus({ preventScroll: true });
      video.currentTime = 0;
      void video.play().catch(() => setBlocked(true));
    }}>{c.replay}</button>}
    {ended && !custom && <AutoNextToggle />}
  </div>;
  // In normal view the manual action follows the title in tab order. Fullscreen and end cards
  // must stay inside the frame, with the same in-flight request and the same media session.
  return slot && !ended && !fullscreen ? createPortal(action, slot) : action;
}
