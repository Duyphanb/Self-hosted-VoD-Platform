import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import './viewerHome.css';
import { useAuth } from '../features/auth/AuthContext';
import { Hero } from '../features/editorial/Hero';
import { decodeHero, decodePins, useEditorial } from '../features/editorial/editorial';
import { PosterLoading } from '../features/movies/components/PosterArt';
import { HomeCard } from '../features/movies/components/HomeCard';
import { HomeVisibility, titleAccessDenied } from '../features/movies/homeVisibility';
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
  return user ? <HomeVisit key={user.id + ':' + generation} /> : null;
}

function HomeVisit() {
  const cache = useQueryClient();
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(() => new Set());
  const [announced, setAnnounced] = useState(0);
  const withdraw = useCallback((id: string) => {
    setWithdrawn(previous => previous.has(id) ? previous : new Set(previous).add(id));
  }, []);
  useEffect(() => {
    if (!withdrawn.size) return;
    // Re-evaluate eligibility. Only the mounted availability tab is active. Personal data stays
    // outside the cache and its row remounts below. Late reads cannot restore the denied title.
    void cache.invalidateQueries({
      type: 'active',
      predicate: ({ queryKey: [key] }) => key === 'editorial' || key === 'home-availability' || key === 'progress'
    });
    const timer = setTimeout(() => setAnnounced(withdrawn.size), 5000);
    return () => clearTimeout(timer);
  }, [withdrawn, cache]);
  return <HomeVisibility.Provider value={{ withdrawn, withdraw }}>
    <Home />
    {withdrawn.size > announced && <p role="alert" className="pointer-events-none fixed inset-x-4 bottom-4 z-30
      mx-auto w-fit rounded-control bg-raised p-3 text-sm text-text">{editorial.unavailable}</p>}
  </HomeVisibility.Provider>;
}

// Fetch in parallel. Only the first unresolved rail owns a skeleton. Later results stay
// out of the layout until the preceding rows have either data (including empty) or an error.
function Home() {
  const hero = useEditorial('/home/hero', decodeHero);
  const { withdrawn } = useContext(HomeVisibility);
  const slides = useMemo(() => hero.data?.filter(slide => !withdrawn.has(slide.titleId)), [hero.data, withdrawn]);
  const watching = useContinueWatching(true);
  const pins = useEditorial('/home/collections', decodePins);
  const [personalReady, setPersonalReady] = useState(false);
  const [availabilityReady, setAvailabilityReady] = useState(false);
  // Hero height is reserved even on failure, so it never blocks the first usable rail.
  const showPins = watching.isFetched;
  const showPersonal = showPins && pins.isFetched;
  const showAvailability = showPersonal && personalReady;
  return <div className="viewer-home grid min-w-0 grid-cols-1 gap-7">
    <h1 className="sr-only" tabIndex={-1}>{strings.layout.home}</h1>
    <Hero slides={slides} error={hero.error} fetching={hero.isFetching}
      retry={() => void hero.refetch()} settled={showAvailability && availabilityReady} />
    <PosterLoading defer={!hero.isFetched}>
      <Watching query={watching} />
      {showPins && <Pins query={pins} />}
      <DiscoveryShelf key={withdrawn.size} defer={!showPersonal} onReady={setPersonalReady} />
      <div hidden={!showAvailability} className="min-w-0">
        <HomeAvailability onReady={setAvailabilityReady} />
      </div>
    </PosterLoading>
  </div>;
}

type RailProps<T> = {
  query: UseQueryResult<T[]>;
  data: T[] | undefined;
  loading: string;
  failed: string;
  children: (items: T[]) => ReactNode;
};

// Retry removes the error button. Keep a local focus target through loading and recovery.
// An empty result stays announced only while that target has focus, then takes no space.
function Rail<T>({ query, data, loading, failed, children }: RailProps<T>) {
  const region = useRef<HTMLDivElement>(null);
  const { error } = query;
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
  const { withdrawn } = useContext(HomeVisibility);
  const data = query.data?.map(row => ({
    ...row, items: row.items.filter(movie => !withdrawn.has(movie.id))
  })).filter(row => row.items.length >= 4);
  return <Rail query={query} data={data} loading={editorial.loading} failed={editorial.failed}>
    {rows => rows.map(row => <TitleRail key={row.id} label={row.name} action={
      <Link className="py-2 text-accent hover:underline" to={`/collections/${row.id}`}>
        {editorial.more} →
      </Link>
    }>
      {row.items.map(movie => <HomeCard key={movie.id} movie={movie} />)}
    </TitleRail>)}
  </Rail>;
}

function Watching({ query }: { query: ReturnType<typeof useContinueWatching> }) {
  const { withdrawn, withdraw } = useContext(HomeVisibility);
  const data = query.data?.filter(item => !withdrawn.has(item.movie.id));
  return <Rail query={query} data={data} loading={strings.progress.loading} failed={strings.viewer.cwFailed}>
    {items => <TitleRail label={strings.viewer.watching} action={
      <div className="resume-links flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <Link className="text-accent hover:underline" to="/library?status=WATCHING">{strings.viewer.trackedWatching}</Link>
        <Link className="text-accent hover:underline" to="/library?tab=resume">{strings.viewer.allTitles}</Link>
      </div>
    }>
      {items.map(item => <li className="relative grid min-w-0 content-start snap-start gap-2" key={item.movie.id}>
        <ContinueWatchingCard item={item} home />
        <More card="movie" label={item.movie.title}>
          <Link to={`/titles/${item.movie.id}`}>{strings.viewer.detail}</Link>
          <Action label={strings.library.hide} onError={error => {
            if (titleAccessDenied(error)) withdraw(item.movie.id);
          }} change={{ feedback: strings.library.hidden,
            path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
        </More>
      </li>)}
    </TitleRail>}
  </Rail>;
}
