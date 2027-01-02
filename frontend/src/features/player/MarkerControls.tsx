import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { type AuthenticationSnapshot, ApiRequestError } from '../../lib/api/client';
import { controls as c } from '../../strings/playerControls';
import { useApiClient } from '../auth/AuthContext';
import { formatTime } from '../movies/markers/times';
import { mediaTimeMs } from './compositeCues';
import { FrameContext } from './frameContext';
import { PlayerMenu } from './PlayerMenu';
import { fetchPlaybackInfo, samePlayback, type PlaybackInfo } from './playbackApi';
import './markers.css';

interface Props {
  info: PlaybackInfo;
  identity: AuthenticationSnapshot;
  update(fresh: PlaybackInfo | null, expected: PlaybackInfo): void;
}

type Skip = 'opening' | 'ending';
type Target = Skip | number;

function interval(info: PlaybackInfo, at: number) {
  for (const name of ['opening', 'ending'] as const) {
    const range = info.markers?.[name];
    if (range && at >= range.startMs && at < range.endMs) return name;
  }
}

export function MarkerControls({ info, identity, update }: Props) {
  const { videoRef, announce, inDocumentPip } = useContext(FrameContext)!;
  const client = useApiClient();
  const choose = useRef<(target: Target) => void>();
  const skip = useRef<HTMLButtonElement>(null);
  const [action, setAction] = useState<Skip>();
  const [chapter, setChapter] = useState(-1);
  const markers = info.markers;

  useLayoutEffect(() => {
    const video = videoRef.current!;
    const root = video.parentElement!;
    // Document PiP adopts the existing frame. Keep visibility, focus and animation on its owner.
    const doc = video.ownerDocument;
    const view = doc.defaultView;
    if (!view || inDocumentPip !== (doc !== document)) return;
    let pending: AbortController | undefined;
    let frame = 0;
    const now = () => mediaTimeMs(video.currentTime);
    const sync = () => {
      const at = now();
      const next = video.seeking || video.ended ? undefined : interval(info, at);
      if (!next && skip.current && video.ownerDocument.activeElement === skip.current) {
        root.focus({ preventScroll: true });
      }
      setAction(next);
      const index = markers?.chapters.findIndex(point => point.timeMs > at) ?? 0;
      setChapter((index < 0 ? markers!.chapters.length : index) - 1);
    };
    // timeupdate alone can lag by several frames. Only sample while a range can change.
    const follow = () => {
      view.cancelAnimationFrame(frame);
      sync();
      if (!video.paused && !video.ended && (markers?.opening || markers?.ending)) {
        frame = view.requestAnimationFrame(follow);
      }
    };
    const cancel = () => {
      pending?.abort();
      pending = undefined;
    };
    async function check(target?: Target) {
      // A visible window can lose focus without becoming hidden. Even then a new focus
      // must supersede the old click and fetch the latest confirmed revision.
      cancel();
      if (video.ownerDocument !== doc || doc.visibilityState === 'hidden') return;
      const controller = new AbortController();
      pending = controller;
      const current = () => {
        const session = client.getAuthenticationSnapshot();
        return !controller.signal.aborted && session?.userId === identity.userId
          && session.generation === identity.generation && video.ownerDocument === doc
          && doc.visibilityState !== 'hidden';
      };
      try {
        const fresh = await fetchPlaybackInfo(client, info.episodeId, controller.signal, identity);
        if (!current()) return;
        update(fresh, info);
        if (!samePlayback(fresh, info) || fresh.markerRevision !== info.markerRevision) {
          if (target !== undefined) announce(c.markersChanged);
          return;
        }
        if (target === undefined || video.seeking) return;
        if (typeof target === 'string' && (video.ended || interval(fresh, now()) !== target)) return;
        const ms = typeof target === 'number' ? fresh.markers?.chapters[target]?.timeMs
          : fresh.markers?.[target]?.endMs;
        if (ms === undefined) return;
        video.currentTime = ms / 1000;
      } catch (error) {
        if (!current()) return;
        if (error instanceof ApiRequestError && [401, 403, 404, 409].includes(error.status)) update(null, info);
        if (target !== undefined) announce(c.markersUnavailable);
      } finally {
        if (pending === controller) pending = undefined;
      }
    }
    choose.current = target => void check(target);
    const refresh = () => void check();
    const events = ['timeupdate', 'seeking', 'seeked', 'playing', 'pause', 'ended', 'ratechange'];
    const invalidations = ['seeking', 'ended', 'vod-source-check', 'vod-switch-check', 'vod-pip-change'];
    invalidations.forEach(type => video.addEventListener(type, cancel));
    events.forEach(type => video.addEventListener(type, follow));
    view.addEventListener('focus', refresh);
    view.addEventListener('blur', cancel);
    view.addEventListener('pagehide', cancel);
    doc.addEventListener('visibilitychange', refresh);
    follow();
    return () => {
      cancel();
      view.cancelAnimationFrame(frame);
      invalidations.forEach(type => video.removeEventListener(type, cancel));
      events.forEach(type => video.removeEventListener(type, follow));
      view.removeEventListener('focus', refresh);
      view.removeEventListener('blur', cancel);
      view.removeEventListener('pagehide', cancel);
      doc.removeEventListener('visibilitychange', refresh);
      if (root.querySelector('.vod-markers')?.contains(video.ownerDocument.activeElement)) {
        root.focus({ preventScroll: true });
      }
    };
  }, [client, info, identity, markers, videoRef, announce, update, inDocumentPip]);

  if (!markers || (!markers.chapters.length && !action)) return null;
  const options = markers.chapters.map(point => formatTime(point.timeMs) + ' · ' + point.label);
  const text = options[chapter] ?? c.chapters;
  return <div className="vod-markers">
    {action && markers[action] && <button type="button" className="vod-skip" ref={skip}
      onClick={() => choose.current?.(action)}>{c[action]}</button>}
    {options.length > 0 && <PlayerMenu label={chapter < 0 ? c.chapters : c.chapters + ' · ' + text}
      text={text} options={options} select={index => choose.current?.(index)} />}
  </div>;
}
