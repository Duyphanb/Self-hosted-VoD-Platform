import { slugify } from '../../lib/slug';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Pagination } from '../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { AuthenticationSupersededError } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { ListReturn } from '../library/CustomLists';
import { MovieGrid, MovieGridSkeleton } from '../movies/components/MovieGrid';
import { ViewerFilters } from './ViewerFilters';
import { applied, genreOptions, loadViewer } from './viewer';

export function SearchPage() {
  return <Viewer search />;
}

export function Viewer({ search = false }: { search?: boolean }) {
  const { user } = useAuth();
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
  if (anime && required) {
    request.set('requiredGenreId', required.id);
    if (match) {
      request.delete('genre');
      request.append('genreId', match.id);
    }
  }
  const missing = anime && (!required || (!!legacy && !match));
  const ready = !search || !!params.get('q')?.trim();
  const {data, error, isFetching, refetch} = useQuery({
    queryKey: ['movies', 'viewer', user?.id, search, request.toString()],
    queryFn: ({signal}) => loadViewer(apiClient, request, search, signal),
    enabled: ready && !missing,
    gcTime: 0
  });
  const last = data?.page.totalPages ?? 0;
  const past = last > 0 && page > last;
  const go = useCallback((next: URLSearchParams, number = 1, replace = false) => {
    const updated = new URLSearchParams(next);
    if (updated.has('section') && !updated.has('type')) updated.set('type', 'all');
    updated.set('page', String(number));
    void navigate(search ? { hash: '#' + updated } : { search: '?' + updated },
      { replace, state: { viewer: true, corrected: replace } });
  }, [navigate, search]);
  useEffect(() => {
    if (past) go(params,last,true);
    else if (location.state?.viewer) results.current?.focus();
  }, [location.key, location.state?.viewer, past, last, go, params]);
  const back = <ListReturn context={params} />;
  if (!ready) return <>{back}<EmptyState title={strings.search.start} /></>;
  const failed = error && !(error instanceof AuthenticationSupersededError);
  const emptyCatalog = !search && !anime && [...params.keys()].every(key =>
    ['list','sort','page','size','section'].includes(key));
  const from = (page - 1) * 24 + 1;
  return <section className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
    <h1 className="text-3xl font-semibold" tabIndex={-1}>
      {search ? strings.search.heading : anime ? strings.viewer.anime : strings.catalog.titles}
    </h1>
    {back}
    <ViewerFilters key={user?.id + location.key} params={params} search={search}
      genres={options.data ?? []} onGenres={() => setOpened(true)} apply={go} />
    {options.isLoading && <p role="status">{strings.viewer.loading}</p>}
    {options.isError && !(options.error instanceof AuthenticationSupersededError) &&
      <ErrorState title={strings.viewer.failed} error={options.error} onRetry={() => void options.refetch()} />}
    <h2 ref={results} tabIndex={-1} className="text-lg font-semibold" aria-live="polite">
      {location.state?.corrected && strings.viewer.corrected}
      {data && !past ? strings.catalog.resultCount(data.page.totalElements) : strings.viewer.results}
      {!!data?.items.length && !past && ` · ${from}–${from + data.items.length - 1}`}
    </h2>
    {failed ? <ErrorState title={search ? strings.search.error : strings.catalog.titlesLoadFailed}
      error={error} isRetrying={isFetching} onRetry={() => {
        results.current?.focus();
        void refetch();
      }} /> : missing && options.isError ? null
      : missing && options.data ? <EmptyState title={strings.search.empty} />
      : !data || past ? <LoadingState label={search ? strings.search.loading : strings.catalog.loadingTitles}>
          <MovieGridSkeleton />
        </LoadingState> : <>
          {data.approximate && <p>{strings.search.approximate}</p>}
          {data.items.length ? <>
            <MovieGrid movies={data.items} />
            <Pagination page={page} totalPages={last} onPageChange={value => go(params,value)} />
          </> : <EmptyState title={emptyCatalog ? strings.viewer.empty : strings.search.empty} />}
        </>}
  </section>;
}
