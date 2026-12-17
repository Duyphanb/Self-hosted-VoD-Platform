import { useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { primaryButtonClass } from '../../components/buttonStyles';
import { ApiRequestError, type AuthenticationSnapshot } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { getMovie } from '../movies/moviesApi';
import { refreshEpisodes } from '../movies/seriesApi';
import { grantStart } from './episodeStart';
import { FrameContext } from './frameContext';
import { fetchPlaybackInfo, type PlaybackInfo } from './playbackApi';
import type { ProgressSaver } from './progressSaver';

const t = strings.series;

function fullscreenElement() {
  const doc = document as Document & { webkitFullscreenElement?: Element };
  return doc.fullscreenElement ?? doc.webkitFullscreenElement;
}

interface Props {
  slot?: HTMLDivElement | null;
  info: PlaybackInfo;
  identity: AuthenticationSnapshot;
  saver: ProgressSaver;
  pending: MutableRefObject<boolean>;
}

export function EpisodeSwitch({ info, identity, saver, pending, slot }: Props) {
  const { videoRef } = useContext(FrameContext)!;
  const client = useApiClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [next, setNext] = useState(info.nextEpisode);
  const [unavailable, setUnavailable] = useState(info.nextEpisodeUnavailable);
  const [ended, setEnded] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const request = useRef<AbortController>();
  const [rechecked, setRechecked] = useState(false);
  const cache = useQueryClient();
  const card = useRef<HTMLDivElement>(null);
  const manualPlay = useRef<HTMLButtonElement>(null);
  const followAction = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);

  useLayoutEffect(() => {
    const update = () => {
      followAction.current = !!card.current?.contains(document.activeElement);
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

  useLayoutEffect(() => {
    const cancel = () => {
      request.current?.abort();
      request.current = undefined;
    };
    window.addEventListener('pagehide', cancel);
    return () => {
      cancel();
      window.removeEventListener('pagehide', cancel);
    };
  }, [location.key]);

  // Moving the action between the portal and the frame replaces its DOM node.
  // Only follow an already focused button, never take focus from the list or controls.
  useLayoutEffect(() => {
    if (followAction.current && document.activeElement === document.body) {
      card.current?.querySelector('button')?.focus({ preventScroll: true });
    }
    followAction.current = false;
  }, [ended, fullscreen]);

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
      request.current?.abort();
      request.current = undefined;
      if (manualPlay.current && manualPlay.current === document.activeElement) {
        video.parentElement?.focus({ preventScroll: true });
      }
      followAction.current = !!card.current?.contains(document.activeElement);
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
    function end() {
      followAction.current = !!card.current?.contains(document.activeElement);
      setEnded(true);
    }
    video.addEventListener('canplay', start);
    video.addEventListener('ended', end);
    video.addEventListener('play', cancel);
    video.addEventListener('pause', cancel);
    video.addEventListener('seeking', seek);
    window.addEventListener('pagehide', cancel);
    return () => {
      live = false;
      video.removeEventListener('canplay', start);
      video.removeEventListener('ended', end);
      video.removeEventListener('play', cancel);
      video.removeEventListener('pause', cancel);
      video.removeEventListener('seeking', seek);
      window.removeEventListener('pagehide', cancel);
    };
  }, [videoRef, pending, info.resumeSeconds]);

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

  async function advance() {
    if (!next || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const root = videoRef.current!.parentElement!;
    const restoreFocus = () => {
      const active = document.activeElement;
      if (card.current?.contains(active) || active === document.body
        || (fullscreenElement() === root && !root.contains(active))) {
        root.focus({ preventScroll: true });
      }
    };
    try {
      const fresh = await fetchPlaybackInfo(client, info.episodeId, controller.signal, identity);
      const current = client.getAuthenticationSnapshot();
      if (controller.signal.aborted || current?.generation !== identity.generation
        || current.userId !== identity.userId) return;
      setFailed(false);
      if (fresh.nextEpisode?.episodeId !== next.episodeId || fresh.titleId !== info.titleId) {
        void refreshEpisodes(cache, info.titleId);
        setRechecked(true);
        if (!fresh.nextEpisode) restoreFocus();
        setNext(fresh.nextEpisode);
        setUnavailable(fresh.nextEpisodeUnavailable);
        return;
      }
      restoreFocus();
      const nonce = grantStart(next.episodeId, identity);
      void navigate('/watch/' + next.episodeId, { state: { playerAutoStart: nonce } });
      return;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && [404, 409].includes(error.status)) {
        restoreFocus();
        setFailed(false);
        void refreshEpisodes(cache, info.titleId);
        setNext(null);
        setUnavailable(true);
      } else {
        setFailed(true);
      }
    } finally {
      if (controller === request.current) request.current = undefined;
    }
  }

  if (blocked) return <div className="vod-end">
    <span role="status">{t.playBlocked}</span>
    <button ref={manualPlay} type="button" className={primaryButtonClass}
      onClick={() => void videoRef.current?.play().catch(() => setBlocked(true))}>{t.play}</button>
  </div>;
  if (!next && !ended && !unavailable && !rechecked) return null;
  const action = <div ref={card} role="group" aria-label={t.next} className={ended ? 'vod-end' : 'vod-next'}>
    <span role="status">{failed ? t.retry : unavailable ? t.blocked : !next ? finished ? t.finished : t.latest : ''}</span>
    {next && <button type="button" className={ended || fullscreen ? primaryButtonClass
      : 'min-h-11 rounded-control px-2 font-semibold text-accent hover:bg-selected-bg hover:underline'} onClick={() => void advance()}>
      {failed ? strings.common.retry : t.next + ' · ' + strings.library.episode(next.displayLabel)}
    </button>}
  </div>;
  // In normal view the manual action follows the title in tab order. Fullscreen and end cards
  // must stay inside the frame, with the same in-flight request and the same media session.
  return slot && !ended && !fullscreen ? createPortal(action, slot) : action;
}
