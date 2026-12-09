import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Pagination } from '../../components/Pagination';
import { Field, Select, TextInput } from '../../components/Primitives';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { AuthenticationSupersededError } from '../../lib/api/client';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { MovieGrid, MovieGridSkeleton } from '../movies/components/MovieGrid';
import { GENRE_MAX_LENGTH, MAX_RELEASE_YEAR, MIN_RELEASE_YEAR, parseGenre } from '../movies/movieListParams';
import { CONTENT_TYPES } from '../movies/moviesApi';
import { findTitles } from './searchApi';
import { readSearchState, searchLocation, type SearchFilters } from './searchState';

export function SearchPage() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const apiClient = useApiClient();
  const state = readSearchState(hash);
  const hasQuery = state.q.trim() !== '';
  const heading = useRef<HTMLHeadingElement>(null);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['title-search', state],
    queryFn: ({ signal }) => findTitles(apiClient, state, signal),
    enabled: hasQuery,
    gcTime: 0
  });

  const changePage = (page: number) => {
    void navigate(searchLocation({ ...state, page }));
    heading.current?.focus();
  };
  const changeFilters = (filters: SearchFilters) => {
    void navigate(searchLocation({ ...state, ...filters, page: 1 }));
  };
  const hasError = error && !(error instanceof AuthenticationSupersededError);

  return (
    <section aria-labelledby="search-heading" className="grid gap-6">
      <h1 className="text-3xl font-semibold" id="search-heading" ref={heading} tabIndex={-1}>
        {strings.search.heading}
      </h1>
      {hasQuery && (
        <SearchFilterForm
          filters={state}
          key={JSON.stringify([state.genre, state.year, state.type])}
          onApply={changeFilters}
        />
      )}
      {!hasQuery && <EmptyState title={strings.search.start} />}
      {hasError && (
        <ErrorState error={error} isRetrying={isFetching} onRetry={() => void refetch()} title={strings.search.error} />
      )}
      {hasQuery && !hasError && !data && (
        <LoadingState label={strings.search.loading}><MovieGridSkeleton /></LoadingState>
      )}
      {data && !hasError && (
        <>
          <div aria-live="polite" className="text-sm text-text-muted">
            <p>{strings.catalog.resultCount(data.page.totalElements)}</p>
            {data.approximate && <p>{strings.search.approximate}</p>}
          </div>
          {data.items.length > 0 && <MovieGrid movies={data.items} />}
          {data.page.totalElements === 0 && <EmptyState title={strings.search.empty} />}
          {data.items.length === 0 && data.page.totalPages > 0 && (
            <EmptyState description={strings.common.pageEnded(data.page.totalPages)} title={strings.common.pageMissing}>
              <Button type="button" variant="secondary" onClick={() => changePage(data.page.totalPages)}>
                {strings.common.lastPage}
              </Button>
            </EmptyState>
          )}
          {data.items.length > 0 && (
            <Pagination onPageChange={changePage} page={state.page} totalPages={data.page.totalPages} />
          )}
        </>
      )}
    </section>
  );
}

function SearchFilterForm({ filters, onApply }: {
  filters: SearchFilters;
  onApply: (filters: SearchFilters) => void;
}) {
  const id = useId();
  const [invalidGenre, setInvalidGenre] = useState(false);

  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const enteredGenre = String(values.get('genre')).trim();
    const genre = parseGenre(enteredGenre);
    const year = String(values.get('year'));
    const type = CONTENT_TYPES.find((type) => type === values.get('type')) ?? null;
    if (enteredGenre && genre === null) {
      setInvalidGenre(true);
      return;
    }
    onApply({ genre, year: year ? Number(year) : null, type });
  };

  return (
    <form aria-label={strings.catalog.filters} className="flex flex-wrap items-start gap-3" onSubmit={apply}>
      <Field
        error={invalidGenre ? strings.catalog.invalidGenreFilter : undefined}
        id={`${id}-genre`}
        label={strings.catalog.genre}
      >
        {(attributes) => (
          <TextInput
            {...attributes}
            defaultValue={filters.genre ?? ''}
            maxLength={GENRE_MAX_LENGTH}
            name="genre"
            onChange={() => setInvalidGenre(false)}
            placeholder={strings.catalog.anyGenre}
          />
        )}
      </Field>
      <Field id={`${id}-year`} label={strings.catalog.year}>
        {(attributes) => (
          <TextInput
            {...attributes}
            defaultValue={filters.year ?? ''}
            max={MAX_RELEASE_YEAR}
            min={MIN_RELEASE_YEAR}
            name="year"
            placeholder={strings.catalog.anyYear}
            type="number"
          />
        )}
      </Field>
      <Field id={`${id}-type`} label={strings.search.type}>
        {(attributes) => (
          <Select {...attributes} defaultValue={filters.type ?? ''} name="type">
            <option value="">{strings.search.anyType}</option>
            {CONTENT_TYPES.map((type) => <option key={type} value={type}>{strings.contentTypes[type]}</option>)}
          </Select>
        )}
      </Field>
      <Button className="mt-7" type="submit" variant="secondary">{strings.catalog.apply}</Button>
    </form>
  );
}
