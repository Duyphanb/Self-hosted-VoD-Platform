import { slugify } from '../../lib/slug';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { rememberResult, resultPosition, type Position } from './resultPosition';
import { viewerEntryKey } from './searchState';
import { CardVisit } from '../movies/components/CardVisit';
import { HomeVisibility } from '../movies/homeVisibility';
import './catalog.css';
import { Pagination } from '../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { AuthenticationSupersededError } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { ListReturn } from '../library/CustomLists';
import { MovieGrid, MovieGridSkeleton } from '../movies/components/MovieGrid';
import { ViewerFilters } from './ViewerFilters';
import { applied, genreOptions, loadViewer, presetTypes, requireAnime } from './viewer';

export function SearchPage() {
  return <Viewer search />;
}

export function Viewer({ search = false }: { search?: boolean }) {
  const { user, generation } = useAuth();
  const key = viewerEntryKey(useLocation());
  return <CardVisit key={user?.id + ':' + generation + ':' + key}>
    <Results search={search} />
  </CardVisit>;
}

function Results({ search }: { search: boolean }) {
  const { user, generation } = useAuth();
  const { withdrawn } = useContext(HomeVisibility);
  const location = useLocation();
  const navigate = useNavigate();
  const apiClient = useApiClient();
  const raw = search ? location.hash.slice(1) : location.search;
  const params = useMemo(() => applied(raw, search), [raw, search]);
  const page = Number(params.get('page'));
  const results = useRef<HTMLHeadingElement>(null);
  const [opened, setOpened] = useState(false);
  const anime = params.has('anime');
  const options = useQuery({
    queryKey: ['genre-options', user?.id],
    queryFn: ({signal}) => genreOptions(apiClient, signal),
    enabled: opened || anime || params.has('genreId') || params.has('requiredGenreId')
  });
  const required = options.data?.find(g => g.slug === 'anime');
  const request = new URLSearchParams(params);
  const legacy = params.get('genre');
  const match = legacy && options.data?.find(g => g.slug === slugify(legacy));
  if (anime && match) {
    request.delete('genre');
    request.append('genreId', match.id);
  }
  const conflict = anime && required && !requireAnime(request, required.id);
  const missing = anime && (!required || (!!legacy && !match));
  const ready = !search || !!params.get('q')?.trim();
  const {data, error, isFetching, refetch} = useQuery({
    queryKey: ['movies', 'viewer', user?.id, search, request.toString()],
    queryFn: ({signal}) => loadViewer(apiClient, request, search, signal),
    enabled: ready && !missing && !conflict,
    gcTime: 0
  });
  const last = data?.page.totalPages ?? 0;
  const past = last > 0 && page > last;
  const entryKey = viewerEntryKey(location);
  const go = useCallback((next: URLSearchParams, number = 1, correction?: { returnTo?: Position }) => {
    const updated = new URLSearchParams(next);
    if (updated.has('section') && !updated.has('type')) updated.set('type', 'all');
    updated.set('page', String(number));
    const state = correction ? { viewer: true, correctedFrom: entryKey, returnTo: correction.returnTo }
      : { viewer: true };
    void navigate(search ? { hash: '#' + updated } : { search: '?' + updated }, { replace: !!correction, state });
  }, [navigate, search, entryKey]);
  const restored = useRef<string>();
  useEffect(() => {
    const saved = resultPosition(window.history.state?.yuumeResult, user?.id, generation);
    const target = saved?.key === location.key ? saved : resultPosition(location.state?.returnTo, user?.id, generation);
    if (past) return go(params, last, { returnTo: target });
    if (restored.current === location.key) return;
    if (target && !data) return;
    restored.current = location.key;
    // A slow response must not interrupt a new search or a filter interaction.
    const active = document.activeElement;
    if ((target || location.state?.correctedFrom) && active
      && !active.matches('body, #main-content, main h1') && active !== results.current) return;
    if (target) {
      const link = results.current?.parentElement?.querySelector<HTMLElement>(`[data-result="${target.id}"]`);
      if (link) {
        link.focus({ preventScroll: true });
        // After rotation the saved offset may be outside the usable viewport.
        const inset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
        const rect = link.getBoundingClientRect();
        if (target.top >= inset && target.top + Math.min(rect.height, 44) <= window.innerHeight) {
          window.scrollBy(0, rect.top - target.top);
        } else {
          link.scrollIntoView({ block: 'center' });
        }
      } else results.current?.focus();
    } else if (location.state?.viewer) results.current?.focus();
  }, [location.key, location.state, past, last, go, params, user?.id, generation, data]);
  const back = <ListReturn context={params} />;
  if (!ready) return <>{back}<EmptyState title={strings.search.start} /></>;
  const failed = error && !(error instanceof AuthenticationSupersededError);
  const emptyCatalog = !search && !anime && [...params.keys()].every(key =>
    ['list','listPage','sort','page','size','section'].includes(key));
  const from = (page - 1) * 24 + 1;
  const items = data?.items.filter(item => !withdrawn.has(item.id));
  return <section className="catalog-view grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]"
    onClickCapture={event => {
      if (!(event.target instanceof Element) || event.metaKey || event.ctrlKey || event.shiftKey
        || event.altKey || event.button !== 0) return;
      const link = event.target.closest('a');
      const card = link?.closest('li')?.querySelector<HTMLElement>('[data-result]');
      if (!user || generation === undefined || !card?.dataset.result
        || link?.pathname !== '/titles/' + card.dataset.result
        || link.target || link.hasAttribute('download') || event.defaultPrevented) return;
      const result = { userId: user.id, generation, key: location.key, id: card.dataset.result,
        top: card.getBoundingClientRect().top };
      rememberResult(result);
      event.preventDefault();
      const state = search ? { result } : { result, browseSearch: location.search };
      void navigate(link.pathname + link.search, { state });
    }}>
    <h1 className="text-3xl font-semibold" tabIndex={-1}>
      {search ? strings.search.heading : anime ? strings.viewer.anime : strings.catalog.titles}
    </h1>
    {!search && <div role="group" aria-label={strings.viewer.browse} className="catalog-groups">
      {(['all', 'movies', 'series', 'anime'] as const).map(group => <button type="button" key={group}
        aria-pressed={group === (anime ? 'anime' : params.get('section') ?? 'all')}
        onClick={() => {
          const next = new URLSearchParams(params);
          for (const key of ['section', 'anime', 'type', 'types']) next.delete(key);
          if (group === 'anime') next.set('anime', '1');
          if (group === 'movies' || group === 'series') {
            next.set('section', group);
            presetTypes(next).forEach(type => next.append('type', type));
          }
          go(next);
        }}>{strings.viewer[group]}</button>)}
    </div>}
    {back}
    <ViewerFilters params={params} search={search}
      genres={options.data ?? []} onGenres={() => setOpened(true)} apply={go} />
    {options.isLoading && <p role="status">{strings.viewer.loading}</p>}
    {options.isError && !(options.error instanceof AuthenticationSupersededError) &&
      <ErrorState title={strings.viewer.failed} error={options.error} onRetry={() => void options.refetch()} />}
    <h2 ref={results} tabIndex={-1} className="text-lg font-semibold" aria-live="polite">
      {location.state?.correctedFrom && strings.viewer.corrected}
      {data && !past ? strings.catalog.resultCount(data.page.totalElements) : strings.viewer.results}
      {!!data?.items.length && !past && ` · ${from}–${from + data.items.length - 1}`}
    </h2>
    {conflict ? <p role="alert">{strings.viewer.topicConflict}</p>
      : failed ? <ErrorState title={search ? strings.search.error : strings.catalog.titlesLoadFailed}
      error={error} isRetrying={isFetching} onRetry={() => {
        results.current?.focus();
        void refetch();
      }} /> : missing && options.isError ? null
      : missing && options.data ? <EmptyState title={strings.search.empty} />
      : !data || past ? <LoadingState label={search ? strings.search.loading : strings.catalog.loadingTitles}>
          <MovieGridSkeleton />
        </LoadingState> : <>
          {data.approximate && <p>{strings.search.approximate}</p>}
          {items?.length ? <>
            <MovieGrid movies={items} />
            <Pagination numberedOnMobile page={page} totalPages={last} onPageChange={value => go(params,value)} />
          </> : <EmptyState title={emptyCatalog ? strings.viewer.empty : strings.search.empty} />}
        </>}
  </section>;
}
