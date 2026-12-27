import { FrameContext } from './frameContext';
import { useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ApiRequestError, type ApiClient, type AuthenticationSnapshot } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { fetchPlaybackInfo, InvalidPlaybackResponseError, type PlaybackInfo } from './playbackApi';
import { readSubtitle, subtitleLoadBudget, type SubtitleTrack, type Vietsub } from './subtitleApi';
import type { SubtitleCue } from './subtitleCues';
import { compositeCues } from './compositeCues';
import { SubtitleDisplay } from './SubtitleDisplay';

interface Props {
  client: ApiClient;
  identity: AuthenticationSnapshot;
  info: PlaybackInfo;
  updateVietsub: (info: PlaybackInfo) => void;
  media: RefObject<HTMLVideoElement>;
}

type Layer = 'dialogue' | 'signs';
type Layers = Partial<Record<Layer, SubtitleCue[] | 'failed'>>;
const role = (track: SubtitleTrack) => track.forced ? 'signs' : 'dialogue';

// The two layers share a start time, with independent GET and recovery limits.
function loadBudgets() {
  const dialogue = subtitleLoadBudget();
  return { dialogue, signs: { ...dialogue } };
}

function subtitleRun({ client, identity, info, updateVietsub }: Props, update: (next: Layers) => void) {
  let controller = new AbortController();
  let current = info.vietsub;
  let layers: Layers = {};
  let rechecked = false;

  function publish(layer: Layer, result?: SubtitleCue[] | 'failed') {
    layers = { ...layers, [layer]: result };
    update(layers);
  }

  function replace(next: Vietsub | null | undefined, budgets = loadBudgets()) {
    if (next?.revision === current?.revision) return;
    controller.abort();
    controller = new AbortController();
    current = next;
    layers = {};
    update(layers);
    next?.tracks.forEach(track => void load(track, budgets));
  }

  async function load(track: SubtitleTrack, budgets: ReturnType<typeof loadBudgets>) {
    const { signal } = controller;
    const layer = role(track);
    const budget = budgets[layer];
    try {
      const cues = await readSubtitle(client, track, identity, signal, budget, info.durationSeconds);
      if (!signal.aborted) publish(layer, cues);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiRequestError && error.status === 404 && !rechecked) {
        const remaining = Math.floor(budget.deadline - performance.now());
        if (remaining <= 0) return publish(layer, 'failed');
        rechecked = true;
        const timeout = AbortSignal.timeout(remaining);
        const next = await fetchPlaybackInfo(client, info.episodeId, AbortSignal.any([signal, timeout]), identity)
          .catch(reason => {
            const unavailable = reason instanceof InvalidPlaybackResponseError
              || (reason instanceof ApiRequestError && [403, 404, 409].includes(reason.status));
            return unavailable ? { ...info, vietsub: null } : undefined;
          });
        if (signal.aborted) return;
        if (next) {
          const binding = next.videoAssetId === info.videoAssetId && next.titleId === info.titleId
            ? next.vietsub : null;
          if (!binding || BigInt(binding.revision) > BigInt(current?.revision ?? '0')) {
            replace(binding, budgets);
            updateVietsub(next);
            return;
          }
        }
      }
      publish(layer, 'failed');
    }
  }

  return {
    replace,
    start() {
      if (controller.signal.aborted) return;
      const budgets = loadBudgets();
      current?.tracks.forEach(track => void load(track, budgets));
    },
    stop() {
      controller.abort();
    },
    retry(layer: Layer) {
      const track = current?.tracks.find(candidate => role(candidate) === layer);
      if (!track || layers[layer] !== 'failed') return;
      // Only load the sibling if this retry discovers a replacement set.
      publish(layer);
      void load(track, loadBudgets());
    }
  };
}

export function ViewerSubtitles(props: Props) {
  const { setCaptions } = useContext(FrameContext)!;
  const [initial] = useState(props);
  const { info, media } = props;
  const [layers, update] = useState<Layers>({});
  const run = useRef<ReturnType<typeof subtitleRun>>();
  useLayoutEffect(() => {
    const session = subtitleRun(initial, update);
    run.current = session;
    queueMicrotask(session.start);
    return session.stop;
  }, [initial]);
  useLayoutEffect(() => {
    run.current?.replace(info.vietsub);
  }, [info.vietsub]);
  useLayoutEffect(() => {
    const text = info.vietsub;
    if (!text || text.mode === 'HARD') setCaptions(text ? 'HARD' : 'failed');
    else if (text.tracks.some(track => layers[role(track)] === 'failed')) setCaptions('failed');
    else setCaptions(text.tracks.every(track => Array.isArray(layers[role(track)])) ? 'SIDECAR' : 'pending');
  }, [info.vietsub, layers, setCaptions]);
  const cues = useMemo(() => compositeCues(
    Array.isArray(layers.dialogue) ? layers.dialogue : [],
    Array.isArray(layers.signs) ? layers.signs : []
  ), [layers]);
  return <>
    {!!cues.length && <SubtitleDisplay media={media} cues={cues} />}
    {(['dialogue', 'signs'] as const).map(layer => layers[layer] === 'failed' &&
      <div className="vod-caption-error" key={layer} role="alert">
        {strings.vietsub.failed(strings.vietsub[layer])}
        <button type="button" className="ml-2 underline" onClick={() => run.current?.retry(layer)}>
          {strings.common.retry} {strings.vietsub[layer]}
        </button>
      </div>)}
  </>;
}
