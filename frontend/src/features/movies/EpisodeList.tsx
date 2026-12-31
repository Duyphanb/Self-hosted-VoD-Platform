import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../components/buttonStyles';
import { ErrorState, LoadingState } from '../../components/StateViews';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { Mark } from '../library/Controls';
import { fetchPlaybackInfo } from '../player/playbackApi';
import { formatPlaybackPosition } from '../progress/playbackTime';
import { ProtectedImage } from './components/ProtectedImage';
import { movieKeys, type MovieDetail } from './moviesApi';
import { getEpisodes, latestEpisode, resumePosition, type EpisodeListItem } from './seriesApi';

const t = strings.series;

function useEpisodes(titleId: string) {
  const apiClient = useApiClient();
  return useQuery({
    queryKey: movieKeys.episodes(titleId),
    queryFn: ({ signal }) => getEpisodes(apiClient, titleId, signal),
    gcTime: 0,
    refetchOnMount: 'always'
  });
}

export function SeriesAction({ movie, controls }: {
  movie: MovieDetail; controls: (hasProgress: boolean) => ReactNode;
}) {
  const episodes = useEpisodes(movie.id);
  const apiClient = useApiClient();
  const playable = movie.playableEpisodeCount ?? 0;
  const done = movie.completedPlayableEpisodeCount ?? 0;
  const items = episodes.isSuccess ? episodes.data : [];
  const first = items.find(item => item.videoStatus === 'READY');
  const anchor = latestEpisode(items);
  // A title may be hidden from Continue Watching or beyond its 50 rows. Ask D4 about the anchor
  // itself. Guessing from visible ordinals could jump over a hidden immediate successor.
  const check = anchor?.videoStatus === 'READY' && anchor.progress?.finished;
  const read = useQuery({
    queryKey: [...movieKeys.all, 'successor', movie.id, anchor?.id],
    enabled: !!check,
    queryFn: ({ signal }) => fetchPlaybackInfo(apiClient, anchor.id, signal),
    gcTime: 0,
    refetchOnMount: 'always'
  });
  const info = check && read.isSuccess && !read.isFetching && read.data.titleId === movie.id ? read.data : null;
  const target = items.find(item => item.id === info?.nextEpisode?.episodeId
    && item.videoStatus === 'READY' && !item.progress?.finished);
  const replayAll = playable > 0 && done === playable && info?.nextEpisodeUnavailable === false;
  const action = target ?? (anchor?.videoStatus === 'READY' && !replayAll ? anchor : first);
  const label = target ? t.next + ' · ' + strings.library.episode(target.displayLabel)
    : action && (action.progress?.finished ? t.replay : resumePosition(action) ? t.resume : t.watch)
      + ' ' + action.displayLabel;
  return <div className="grid grid-cols-1 gap-2">
    <p>{t.counts(movie.episodeCount ?? 0, playable, movie.expectedEpisodeCount)}</p>
    {playable > 0 && <>
      <span>{t.progress(done, playable)}</span>
      <progress className="yuume-progress h-1.5 w-full max-w-lg" value={done} max={playable} aria-label={t.episodes} />
    </>}
    {anchor?.videoStatus === 'READY' && anchor.progress?.currentSeconds === 0 && !anchor.progress.finished && (
      <p className="text-sm text-text-muted">{t.zeroAnchor(anchor.displayLabel)}</p>
    )}
    <div className="relative flex flex-wrap items-center gap-2">
      {/* A new episode can become playable between the Detail and Episodes reads. */}
      {movie.status === 'PUBLISHED' && (action
        ? <Link className={primaryButtonClass + ' episode-action'} to={`/watch/${action.id}`}>{label}</Link>
        : playable > 0 && episodes.isPending && <span aria-hidden="true" className="episode-action rounded-control bg-raised" />)}
      {controls(!!anchor)}
    </div>
    <div className="flex flex-wrap items-center gap-2 empty:hidden">
      {info?.nextEpisodeUnavailable && <span role="status">{t.blocked}</span>}
      {check && read.isError && <button type="button" className={secondaryButtonClass}
        onClick={() => void read.refetch()}>{t.retry} · {strings.common.retry}</button>}
    </div>
  </div>;
}

export function EpisodeList({ titleId, current, duration, backdrop }: {
  backdrop?: MovieDetail['backdropImage'];
  titleId: string; current?: string; duration?: number | null;
}) {
  const query = useEpisodes(titleId);
  if (query.isError || !query.data) {
    // In the player the panel owns the second column even while the list is pending or unavailable.
    return <div className={current ? 'vod-episodes min-w-0' : undefined}>
      {query.isError
        ? <ErrorState title={t.failedEpisodes} error={query.error} onRetry={() => void query.refetch()} />
        : <LoadingState label={t.loadingEpisodes}>
            {!current && <div className="h-80 rounded-lg bg-surface" />}
          </LoadingState>}
    </div>;
  }
  const items = query.data;
  const previous = items[items.findIndex(item => item.id === current) - 1];
  return <section aria-label={t.episodes} className="vod-episodes grid min-w-0 grid-cols-1 content-start gap-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-semibold">{t.episodes}</h2>
      {previous?.videoStatus === 'READY' &&
        <Link className="py-1 text-sm text-accent hover:underline" to={`/watch/${previous.id}`}>{t.previous}</Link>}
    </div>
    {!items.length ? <p>{t.noEpisodes}</p> :
      <ol className={current ? 'grid content-start gap-3 p-1'
        : 'grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3'}>
        {items.map(item => <EpisodeRow key={item.id} item={item} backdrop={backdrop} compact={!!current}
          active={item.id === current} duration={item.id === current ? duration : undefined} />)}
      </ol>}
  </section>;
}

function EpisodeRow({ item, compact, active, duration, backdrop }: {
  backdrop?: MovieDetail['backdropImage'];
  item: EpisodeListItem; compact: boolean; active: boolean; duration?: number | null;
}) {
  const ready = item.videoStatus === 'READY';
  const label = strings.library.episode(item.displayLabel);
  const progress = item.progress;
  const seconds = duration ?? (item.durationSeconds === undefined ? progress?.durationSeconds : item.durationSeconds);
  const resume = resumePosition(item, seconds);
  const status = !ready ? strings.catalog.unavailable : progress?.finished ? t.watched
    : resume ? strings.progress.resumeAt(formatPlaybackPosition(resume))
    : progress ? t.fromStart : seconds ? t.unstarted : t.unknownLength;
  const caption = <>
    <span className={compact ? 'relative grid w-[128px] shrink-0' : 'relative grid w-full'}>
      <span className="relative flex aspect-video items-center justify-center rounded-lg
        bg-gradient-to-br from-rose-900 to-zinc-950 font-semibold text-white">
        <span aria-hidden="true">{ready ? '▶' : '—'}</span>
        {item.frameImage ? <ProtectedImage art={item.frameImage} fallback={backdrop} />
          : backdrop && <ProtectedImage art={backdrop} />}
        {compact && ready && !!seconds && <span className="absolute bottom-1 right-1 rounded bg-black/90
          px-1 text-xs tabular-nums">{formatPlaybackPosition(seconds)}</span>}
      </span>
      {ready && resume > 0 && !!seconds && <progress className="yuume-progress absolute bottom-0 h-1 w-full"
        aria-label={t.progressLabel + ' · ' + label} max={seconds} value={resume} />}
    </span>
    <span className="grid min-w-0 gap-1">
      <strong>{label}{item.name && ' · ' + item.name}</strong>
      <span className="text-sm text-text-muted">
        {active && t.current + ' · '}{ready && progress?.finished ? '✓ ' : ''}{status}
        {!compact && ready && seconds ? ' · ' + formatPlaybackPosition(seconds) : ''}
      </span>
    </span>
  </>;
  const row = compact ? 'flex items-center gap-3' : 'episode-link grid gap-3';
  const synopsis = item.synopsis?.trim() &&
    <p className="whitespace-pre-line text-sm leading-relaxed text-text-muted">{item.synopsis}</p>;
  return <li className={`min-w-0 space-y-2 rounded-lg border p-2 [overflow-wrap:anywhere]
    ${active || (!compact && ready && resume > 0) ? 'border-accent bg-selected-bg' : 'border-transparent'}`}>
    {ready ? <Link aria-current={active ? 'page' : undefined} className={row + ' viewer-card'}
      to={`/watch/${item.id}`}>{caption}</Link> : <div className={row}>{caption}</div>}
    {compact ? synopsis : synopsis && <details>
      <summary className="cursor-pointer py-2 text-sm font-semibold text-accent">
        {strings.admin.synopsis}<span className="sr-only"> · {label}</span>
      </summary>
      {synopsis}
    </details>}
    {!compact && <Mark compact episode={item} completed={!!progress?.finished} />}
  </li>;
}
