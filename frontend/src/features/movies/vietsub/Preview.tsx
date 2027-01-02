import { vietnameseStrings } from '../../../strings/vi';
import Hls from 'hls.js';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import { useContext, useEffect, useMemo, useState } from 'react';
import { ApiRequestError, type AuthenticationSnapshot } from '../../../lib/api/client';
import { useApiClient } from '../../auth/AuthContext';
import { compositeCues, mediaTimeMs } from '../../player/compositeCues';
import { HlsAuthentication, failedRequest } from '../../player/hlsAuthentication';
import { createHlsConfig } from '../../player/playbackRun';
import { SubtitleDisplay } from '../../player/SubtitleDisplay';
import { previewStop, readManagement, unchanged, type Snapshot, type Timeline } from './adminApi';
import { Waveform } from './Waveform';
import { comparisonScope, comparisonStart, PreviewComparison } from './comparison';
import { clock } from './timing';
import type { AdminEpisode } from '../catalogAdminApi';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  identity: AuthenticationSnapshot;
  snapshot: Snapshot;
  episode: AdminEpisode;
  timeline: Timeline;
  onInvalid: (error?: unknown) => void;
  onDuration: (ms: number) => void;
  onTime: (ms: number) => void;
  media: React.RefObject<HTMLVideoElement>;
  reviewing: boolean;
}

export function Preview({
  media, identity, snapshot, episode, timeline, onInvalid, onDuration, onTime, reviewing
}: Props) {
  const client = useApiClient();
  const comparison = useContext(PreviewComparison);
  const [time, setTime] = useState(0);
  const [end, setEnd] = useState(0);
  const cues = useMemo(() => compositeCues(timeline.dialogue, timeline.signs), [timeline]);
  useEffect(() => {
    const video = media.current!;
    const auth = new HlsAuthentication(client, identity, { asset: snapshot.videoAssetId, preview: true });
    const scope = comparisonScope(identity, snapshot);
    const pending = comparison?.peek();
    const start = (duration: number) => comparisonStart(pending, snapshot.videoAssetId, scope, duration);
    const hls = new Hls(createHlsConfig(auth, start(snapshot.durationSeconds)));
    const controller = new AbortController();
    let active = true;
    // Capture only on an explicit A/B switch. Never persist or forward a Viewer position.
    const capture = () => active && !video.error && video.readyState >= 1
      ? { seconds: video.currentTime, scope } : undefined;
    const detach = comparison?.attach(capture);
    const restore = () => {
      if (!active || !comparison || comparison.peek() !== pending) return;
      comparison.clear();
      const seconds = start(video.duration);
      if (seconds > 0) video.currentTime = seconds;
    };
    if (pending) video.addEventListener('loadedmetadata', restore, { once: true });
    const close = () => {
      if (!active) return;
      active = false;
      video.removeEventListener('loadedmetadata', restore);
      detach?.();
      controller.abort();
      auth.dispose();
      hls.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
    const invalidate = (reason?: unknown) => {
      if (!active) return;
      if (comparison) comparison.clear();
      close();
      onInvalid(reason);
    };
    hls.on(Hls.Events.ERROR, (_, error) => {
      const stop = previewStop(failedRequest(error).status, auth.failureFor(error.networkDetails), error.fatal);
      if (stop !== undefined) invalidate(stop === 'media' ? undefined : new ApiRequestError(stop, null));
    });
    hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
      if (!active) return;
      const duration = Math.floor(details.totalduration * 1000 + 1e-6);
      setEnd(duration);
      onDuration(duration);
    });
    hls.loadSource(snapshot.hlsManifestUrl);
    hls.attachMedia(video);
    const verify = () => {
      if (document.visibilityState !== 'visible') return;
      // Recheck the live READY cut and track rights without recording another Preview open.
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
      const cut = client.request<Pick<Snapshot, 'videoAssetId' | 'activationGeneration' | 'attempt'>>(
        '/admin/video-assets/' + snapshot.videoAssetId + '/markers',
        { authenticated: true, identity, signal, cache: 'no-store' });
      void Promise.all([readManagement(client, identity, episode, signal), cut]).then(([fresh, selected]) => {
        if (!unchanged(snapshot, fresh) || selected.videoAssetId !== snapshot.videoAssetId
          || selected.activationGeneration !== snapshot.activationGeneration || selected.attempt !== snapshot.attempt
          || snapshot.tracks.some(t => !fresh.managed.some(m => m.id === t.id && !m.blockedReason))) invalidate();
      }).catch(invalidate);
    };
    document.addEventListener('visibilitychange', verify);
    window.addEventListener('pagehide', invalidate);
    return () => {
      document.removeEventListener('visibilitychange', verify);
      window.removeEventListener('pagehide', invalidate);
      close();
    };
  }, [client, comparison, episode, identity, media, onDuration, onInvalid, snapshot]);

  const sync = () => {
    const ms = mediaTimeMs(media.current!.currentTime);
    setTime(ms);
    onTime(ms);
  };
  return <>
    <div className="relative bg-black [container-type:inline-size]">
      <video ref={media} controls playsInline className="aspect-video w-full" aria-label={t.previewVideo}
        onTimeUpdate={sync} onSeeked={sync} onPause={sync} onError={onInvalid} />
      <SubtitleDisplay media={media} cues={cues} />
    </div>
    <p className="flex flex-wrap justify-between gap-1 text-sm text-text-muted">
      <span>{copy.current}</span>
      <span className="font-mono text-text">{clock(time)} / {clock(end)}</span>
    </p>
    <details hidden={!reviewing}>
      <summary>{copy.waveform}</summary>
      <Waveform media={media} cues={cues} />
    </details>
  </>;
}
