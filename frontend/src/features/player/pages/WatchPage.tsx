import { EpisodeList } from '../../movies/EpisodeList';
import { usePendingStart } from '../episodeStart';
import { PlayerFrame } from '../PlayerFrame';
import { vietnameseStrings as strings } from '../../../strings/vi';
import {
  Component,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { secondaryButtonClass } from '../../../components/buttonStyles';
import { ErrorState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { isVideoProcessing } from '../../movies/movieAvailability';
import { getWatchedTitle, movieKeys, type MovieSummary, type WatchedTitle } from '../../movies/moviesApi';
import { fetchPlaybackInfo, type PlaybackInfo } from '../playbackApi';
import { usePlaybackInfo } from '../playbackQueries';

// hls.js is large; the player loads only when a movie is about to play.
const HlsPlayer = lazy(() => import('../HlsPlayer').then((module) => ({ default: module.HlsPlayer })));


type WatchPageState =
  | { kind: 'notFound' }
  | { kind: 'loading' }
  | { kind: 'error'; error: unknown }
  | { kind: 'notReady'; movie: WatchedTitle; label: string }
  | { kind: 'ready'; movie: WatchedTitle; playbackInfo: PlaybackInfo };

/** Whether each query has answered since this visit started, as opposed to holding an older cached answer. */
interface FetchedOnThisVisit {
  movie: boolean;
  playback: boolean;
}

interface QueryResult<T> {
  data: T | undefined;
  error: unknown;
  isError: boolean;
}

/**
 * The watch page (Issue 6.7): the movie's title, the authenticated player at the resume position, and the
 * description. It maps the playback API per ADR-011 D7: 404 EPISODE_NOT_FOUND shows the not-found state and
 * 409 VIDEO_NOT_READY shows the viewer-facing availability label, never a failure code or message. Any
 * other error shows the error state with Retry.
 */
export function WatchPage() {
  const episodeId = (useParams().episodeId ?? '').toLowerCase();
  // Subscribing to the session re-renders the page when the session changes, even for the same viewer:
  // the cleared queries run again and the new identity gets a new player.
  useAuth();
  const apiClient = useApiClient();
  const movie = useQuery({
    queryKey: movieKeys.watchedTitle(episodeId),
    queryFn: ({ signal }) => getWatchedTitle(apiClient, episodeId, signal),
    enabled: isCanonicalUuid(episodeId),
    refetchOnMount: 'always'
  });
  const playback = usePlaybackInfo(episodeId);
  const pageRef = useRef<HTMLDivElement>(null);
  // Whether this visit already used its one automatic recheck of a 409; each new movie ID is a new visit.
  const recheckUsed = useRef(false);
  const state = watchPageState(episodeId, movie, playback, {
    movie: movie.isFetchedAfterMount,
    playback: playback.isFetchedAfterMount
  });

  // The player's own requests belong to the viewer it was mounted for: a new identity gets a new player.
  const currentIdentity = apiClient.getAuthenticationSnapshot();
  const identityKey = currentIdentity ? `${currentIdentity.userId}:${currentIdentity.generation}` : 'signed-out';
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the snapshot is captured once per identity.
  const playerIdentity = useMemo(() => apiClient.getAuthenticationSnapshot(), [apiClient, identityKey]);
  const [nextSlot, setNextSlot] = useState<HTMLDivElement | null>(null);
  const pending = usePendingStart(episodeId, playerIdentity, state.kind !== 'ready' && state.kind !== 'loading');
  const series = 'movie' in state && state.movie.contentType !== 'MOVIE';
  const playerTitle = 'movie' in state
    ? series ? state.movie.title + ' · ' + strings.library.episode(state.movie.episodeLabel) : state.movie.title
    : strings.player.watchTitle;
  const reloadPlaybackInfo = useCallback(() => {
    if (!playerIdentity) {
      return Promise.reject(new AuthenticationSupersededError());
    }
    return fetchPlaybackInfo(apiClient, episodeId, undefined, playerIdentity);
  }, [apiClient, episodeId, playerIdentity]);

  // A new visit, also a return to a movie opened earlier, gets its own recheck. This effect runs before
  // the recheck effect below, in the same commit.
  useEffect(() => {
    recheckUsed.current = false;
  }, [episodeId]);

  // A 409 that raced the end of encoding: the movie already reports READY, so ask once more.
  const notReadyButMovieReady = state.kind === 'notReady' && state.movie.videoStatus === 'READY';
  useEffect(() => {
    if (notReadyButMovieReady && !recheckUsed.current) {
      recheckUsed.current = true;
      void playback.refetch();
    }
  }, [notReadyButMovieReady, playback]);

  const retry = () => {
    // The Retry button disappears while loading; keep keyboard focus on the stable page region.
    pageRef.current?.focus({ preventScroll: true });
    if (movie.isError) {
      void movie.refetch();
    }
    if (playback.isError) {
      void playback.refetch();
    }
  };

  const checkAgain = () => {
    pageRef.current?.focus({ preventScroll: true });
    void movie.refetch();
    void playback.refetch();
  };

  const retrying = (movie.isError && movie.isFetching) || (playback.isError && playback.isFetching);
  const announcement = state.kind === 'notReady' ? state.label : '';

  let content: ReactNode;
  if (state.kind === 'notFound') {
    content = (
      <NotFoundPage
        description={strings.catalog.titleMissingDescription}
        link={{ to: '/titles', label: strings.catalog.backToTitles }}
        title={strings.catalog.titleMissing}
      />
    );
  } else if (state.kind === 'loading') {
    content = (
      <>
        <h1 className="text-3xl font-semibold text-white">{strings.layout.watch}</h1>
      </>
    );
  } else if (state.kind === 'error') {
    content = (
      <>
        <ErrorState
          error={state.error}
          headingLevel={1}
          isRetrying={retrying}
          onRetry={retry}
          title={strings.catalog.titleLoadFailed}
        />
      </>
    );
  } else if (state.kind === 'notReady') {
    content = (
      <>
        {/* Only a playback request started by the page or the viewer disables the button, never a reconnect. */}
        <UnavailableNotice
          checking={playback.isFetching}
          label={state.label}
          onCheckAgain={checkAgain}
        />
      </>
    );
  } else {
    content = (
      <>
        <PlayerLoadBoundary>
          <Suspense fallback={<p>{strings.player.loadingPlayer}</p>}>
            <HlsPlayer
              key={episodeId}
              nextSlot={nextSlot}
              pendingStartRef={series ? pending : undefined}
              episodeId={episodeId}
              playbackInfo={state.playbackInfo}
              reloadPlaybackInfo={reloadPlaybackInfo}
              title={playerTitle}
            />
          </Suspense>
        </PlayerLoadBoundary>
      </>
    );
  }

  return (
    <div
      aria-label={strings.player.watchTitle}
      className="grid min-w-0 grid-cols-1 gap-6 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
      data-route-focus ref={pageRef}
      role="region"
      tabIndex={-1}
    >
      <div className={series ? 'vod-series grid min-w-0 grid-cols-1 gap-4' : 'contents'}>
      <PlayerFrame
        key={identityKey}
        series={series}
        title={playerTitle}
        userId={currentIdentity?.userId ?? ''}
        announcement={announcement}
        unavailable={state.kind !== 'ready' && state.kind !== 'loading'}
        loadingLabel={state.kind === 'loading' ? strings.catalog.loadingTitle : undefined}
        focusOnReady
      >
        {content}
      </PlayerFrame>
      {'movie' in state ? (
        <div className="vod-watch-info grid min-w-0 gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <MovieTitle movie={state.movie} series={series} />
            {series && <div ref={setNextSlot} className="min-w-0 empty:hidden" />}
            {!series && <BackLink to={`/titles/${state.movie.id}`}>{strings.catalog.backToDetails}</BackLink>}
          </div>
          {!series && <MovieDescription movie={state.movie} />}
        </div>
      ) : state.kind !== 'notFound' && <BackLink to="/titles">{strings.catalog.backToTitles}</BackLink>}
      {series && 'movie' in state && <EpisodeList titleId={state.movie.id} current={episodeId}
        backdrop={state.movie.backdropImage}
        duration={state.kind === 'ready' ? state.playbackInfo.durationSeconds : null} />}
      {series && 'movie' in state && <MovieDescription movie={state.movie} />}
      </div>
    </div>
  );
}

/**
 * The page state from the route and both queries. A query whose session was replaced is treated as still
 * loading: the cache is cleared and the queries run again for the new identity. Once the movie and its
 * playback info are both known, only a not-found answer takes the player away: a failed background refetch
 * must not stop playback that works. The player mounts only with playback info fetched on this visit: a
 * cached answer of an earlier visit holds an older resume position, and the player keeps the position it
 * mounted with.
 */
function watchPageState(
  episodeId: string,
  movie: QueryResult<WatchedTitle>,
  playback: QueryResult<PlaybackInfo>,
  fetchedOnThisVisit: FetchedOnThisVisit
): WatchPageState {
  if (!isCanonicalUuid(episodeId)) {
    return { kind: 'notFound' };
  }
  const movieError = realError(movie);
  const playbackError = realError(playback);
  if (isMovieNotFound(movieError) || isMovieNotFound(playbackError)) {
    return { kind: 'notFound' };
  }
  if (movie.data && playback.data && !playback.isError && fetchedOnThisVisit.playback) {
    return { kind: 'ready', movie: movie.data, playbackInfo: playback.data };
  }
  if (movieError) {
    return { kind: 'error', error: movieError };
  }
  if (isVideoNotReady(playbackError)) {
    // The label comes from a movie answer fetched on this visit, never from an older cached one. A later
    // refresh, for example after a reconnect, keeps the label until its answer arrives.
    return movie.data && fetchedOnThisVisit.movie
      ? { kind: 'notReady', movie: movie.data, label: unavailableLabel(movie.data) }
      : { kind: 'loading' };
  }
  if (playbackError) {
    return { kind: 'error', error: playbackError };
  }
  return { kind: 'loading' };
}

function realError(query: QueryResult<unknown>): unknown {
  if (!query.isError || query.error instanceof AuthenticationSupersededError) {
    return null;
  }
  return query.error;
}

function isMovieNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 404 && error.apiError?.code === 'EPISODE_NOT_FOUND';
}

function isVideoNotReady(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 409 && error.apiError?.code === 'VIDEO_NOT_READY';
}

/** The viewer-facing label of a movie without a playable asset (ADR-011 D7, D18). */
function unavailableLabel(movie: MovieSummary): string {
  return isVideoProcessing(movie.videoStatus)
    ? strings.catalog.processing : strings.catalog.unavailable;
}

function MovieTitle({ movie, series }: { movie: WatchedTitle; series: boolean }) {
  const type = movie.contentType === 'UNKNOWN' ? strings.common.unknown : strings.contentTypes[movie.contentType];
  return (
    <div className="min-w-0">
      <h1 className="break-words text-2xl font-semibold text-text [overflow-wrap:anywhere]">
        {series && <span className="block">
          {strings.library.episode(movie.episodeLabel)}{movie.episodeName && ' · ' + movie.episodeName}
        </span>}
        <Link className={series ? 'text-base text-text-muted hover:underline' : undefined}
          to={`/titles/${movie.id}`}>{movie.title}</Link>
      </h1>
      {!series && <p className="mt-1 text-text-muted">{[type, movie.releaseYear].filter(Boolean).join(' · ')}</p>}
    </div>
  );
}

function MovieDescription({ movie }: { movie: MovieSummary }) {
  return (
    <section aria-labelledby="watch-description-heading" className="min-w-0">
      <h2 className="text-lg font-semibold text-white" id="watch-description-heading">{strings.catalog.description}</h2>
      <p className="mt-2 whitespace-pre-line break-words text-slate-300">{movie.description}</p>
    </section>
  );
}

interface UnavailableNoticeProps {
  label: string;
  checking: boolean;
  onCheckAgain(): void;
}

function UnavailableNotice({ label, checking, onCheckAgain }: UnavailableNoticeProps) {
  const message = label === strings.catalog.processing
    ? strings.player.stillProcessing
    : strings.player.cannotWatch;
  return (
    <section
      aria-labelledby="watch-availability-heading"
      className="rounded-lg border border-slate-700 bg-slate-900/60 p-6"
    >
      <h2 className="text-lg font-semibold text-white" id="watch-availability-heading">{label}</h2>
      <p className="mt-2 text-sm text-slate-300">{message}</p>
      <button className={`${secondaryButtonClass} mt-4`} disabled={checking} onClick={onCheckAgain} type="button">
        {checking ? strings.player.checking : strings.player.checkAgain}
      </button>
    </section>
  );
}

function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link className={`${secondaryButtonClass} justify-self-start`} to={to}>{children}</Link>;
}

interface PlayerLoadBoundaryState {
  failed: boolean;
}

/**
 * The player's code could not be loaded, for example in a tab opened before a deployment replaced the
 * player chunk. The page stays; reloading it fetches the current code.
 */
class PlayerLoadBoundary extends Component<{ children: ReactNode }, PlayerLoadBoundaryState> {
  state: PlayerLoadBoundaryState = { failed: false };

  static getDerivedStateFromError(): PlayerLoadBoundaryState {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      <div className="rounded-lg border border-rose-500/50 bg-rose-500/10 p-6" role="alert">
        <p className="text-sm text-rose-100">{strings.player.loadFailed}</p>
        <button
          className={`${secondaryButtonClass} mt-4`}
          onClick={() => window.location.reload()}
          type="button"
        >
          {strings.player.reload}
        </button>
      </div>
    );
  }
}
