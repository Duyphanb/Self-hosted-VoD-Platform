import type { UseQueryResult } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../features/auth/AuthContext';
import { Hero } from '../features/editorial/Hero';
import { decodeHero, decodePins, useEditorial } from '../features/editorial/editorial';
import { PosterLoading } from '../features/movies/components/PosterArt';
import { MovieCard } from '../features/movies/components/MovieCard';
import { editorial } from '../strings/editorial';
import { TitleRail } from '../components/TitleRail';
import { HomeAvailability } from '../features/movies/components/HomeAvailability';
import { DiscoveryShelf } from '../features/movies/components/DiscoveryShelf';
import { Action } from '../features/library/Controls';
import { More } from '../features/library/More';
import { Link } from 'react-router-dom';
import { ErrorState, LoadingState } from '../components/StateViews';
import { ContinueWatchingCard } from '../features/progress/components/ContinueWatchingCard';
import { useContinueWatching } from '../features/progress/continueWatchingQueries';
import { AuthenticationSupersededError } from '../lib/api/client';
import { vietnameseStrings as strings } from '../strings/vi';

export function ViewerHome() {
  const { user, generation } = useAuth();
  return user ? <Home key={user.id + ':' + generation} /> : null;
}

// Fetch in parallel. Only the first unresolved rail owns a skeleton. Later results stay
// out of the layout until the preceding rows have either data (including empty) or an error.
function Home() {
  const hero = useEditorial('/home/hero', decodeHero);
  const watching = useContinueWatching(true);
  const pins = useEditorial('/home/collections', decodePins);
  const [personalReady, setPersonalReady] = useState(false);
  const [availabilityReady, setAvailabilityReady] = useState(false);
  // Hero height is reserved even on failure, so it never blocks the first usable rail.
  const showPins = watching.isFetched;
  const showPersonal = showPins && pins.isFetched;
  const showAvailability = showPersonal && personalReady;
  return <div className="-mt-4 grid min-w-0 grid-cols-1 gap-8 lg:-mt-6">
    <h1 className="sr-only" tabIndex={-1}>{strings.layout.home}</h1>
    <Hero slides={hero.data} error={hero.error} fetching={hero.isFetching}
      retry={() => void hero.refetch()} settled={showAvailability && availabilityReady} />
    <PosterLoading defer={!hero.isFetched}>
      <Watching query={watching} />
      {showPins && <Pins query={pins} />}
      <DiscoveryShelf defer={!showPersonal} onReady={setPersonalReady} />
      <div hidden={!showAvailability} className="min-w-0">
        <HomeAvailability onReady={setAvailabilityReady} />
      </div>
    </PosterLoading>
  </div>;
}

type RailProps<T> = {
  query: UseQueryResult<T[]>;
  loading: string;
  failed: string;
  children: (items: T[]) => ReactNode;
};

// Retry removes the error button. Keep a local focus target through loading and recovery.
// An empty result stays announced only while that target has focus, then takes no space.
function Rail<T>({ query, loading, failed, children }: RailProps<T>) {
  const region = useRef<HTMLDivElement>(null);
  const { error, data } = query;
  const empty = !error && data?.length === 0;
  function retry() {
    region.current?.focus({ preventScroll: true });
    void query.refetch();
  }
  return <div ref={region} tabIndex={-1} className={empty ? 'hidden focus:block' : 'grid min-w-0 grid-cols-1 gap-8'}>
    {error && !(error instanceof AuthenticationSupersededError) ? <div className="min-h-64">
      <ErrorState title={failed} error={error} isRetrying={query.isFetching} onRetry={retry} />
    </div> : !data ? <LoadingState label={loading}>
      <div className="h-64 rounded-panel bg-surface" />
    </LoadingState> : data.length ? children(data) : <p role="status">{editorial.retryEmpty}</p>}
  </div>;
}

function Pins({ query }: { query: UseQueryResult<ReturnType<typeof decodePins>> }) {
  return <Rail query={query} loading={editorial.loading} failed={editorial.failed}>
    {rows => rows.map(row => <TitleRail key={row.id} label={row.name} action={
      <Link className="py-2 text-accent hover:underline" to={`/collections/${row.id}`}>
        {editorial.more} →
      </Link>
    }>
      {row.items.map(movie => <li className="min-w-0 snap-start" key={movie.id}>
        <MovieCard movie={movie} listTile />
      </li>)}
    </TitleRail>)}
  </Rail>;
}

function Watching({ query }: { query: ReturnType<typeof useContinueWatching> }) {
  return <Rail query={query} loading={strings.progress.loading} failed={strings.viewer.cwFailed}>
    {data => <TitleRail label={strings.viewer.watching} action={
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <Link className="text-accent hover:underline" to="/library?status=WATCHING">{strings.viewer.trackedWatching}</Link>
        <Link className="text-accent hover:underline" to="/library?tab=resume">{strings.viewer.allTitles}</Link>
      </div>
    }>
      {data.map(item => <li className="relative grid min-w-0 content-start snap-start gap-2" key={item.movie.id}>
        <ContinueWatchingCard item={item} />
        <More card="movie" label={item.movie.title}>
          <Link to={`/titles/${item.movie.id}`}>{strings.viewer.detail}</Link>
          <Action label={strings.library.hide} change={{ feedback: strings.library.hidden,
            path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
        </More>
      </li>)}
    </TitleRail>}
  </Rail>;
}
