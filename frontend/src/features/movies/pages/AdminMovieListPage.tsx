import { revisionText } from '../../../strings/revision';
import { workspace as t } from '../../../strings/adminWorkspace';
import { AdminCatalogTable } from '../components/AdminCatalogTable';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Select, TextInput } from '../../../components/Primitives';
import { Pagination } from '../../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { adminMovieListSearchParams, clearRejectedAdminFilters, parseAdminMovieListParams, toAdminMovieListQuery } from '../adminMovieListParams';
import { useAdminMovies } from '../adminMovieQueries';
import { ArchiveMovieDialog } from '../components/ArchiveMovieDialog';
import { type MovieStatus, type MovieSummary } from '../moviesApi';
import './adminCatalog.css';

function searchKey(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').trim();
}

type Notice = { text: string; entryKey: string | null } | null;
const STATUS_FILTERS: ReadonlyArray<{ label: string; value: MovieStatus | null }> = [
  { label: strings.catalog.all, value: null }, { label: strings.catalog.draft, value: 'DRAFT' },
  { label: strings.catalog.published, value: 'PUBLISHED' }, { label: strings.catalog.archived, value: 'ARCHIVED' }
];

export function AdminMovieListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const params = useMemo(() => parseAdminMovieListParams(searchParams), [searchParams]);
  const query = useAdminMovies(toAdminMovieListQuery(params));
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = useNavigationType();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [filter, setFilterText] = useState(() => searchParams.get('find') ?? '');
  const [composition, setComposition] = useState<string | null>(null);
  const composing = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const setFilter = (value: string) => {
    setComposition(null);
    setFilterText(value);
    if (value === (searchParams.get('find') ?? '')) return;
    const next = new URLSearchParams(searchParams);
    if (value) next.set('find', value);
    else next.delete('find');
    setSearchParams(next, { replace: true, state: { editingFilter: true } });
  };
  const term = searchKey(filter);
  const matches = query.data?.items.filter(movie =>
    searchKey([movie.title, movie.slug, movie.releaseYear].join(' ')).includes(term)) ?? [];
  const incomingMessage = savedMessage(location.state);
  const [notice, setNotice] = useState<Notice>(() =>
    incomingMessage ? { text: incomingMessage, entryKey: null } : null
  );
  const [statusText, setStatusText] = useState('');
  const [noticeLocationKey, setNoticeLocationKey] = useState(location.key);
  const [selected, setSelected] = useState<{ movie: MovieSummary; trigger: HTMLElement } | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const returnTo = `${location.pathname}${location.search}`;
  const failed = query.isError && !(query.error instanceof AuthenticationSupersededError);
  const rejected = failed && query.error instanceof ApiRequestError && query.error.status === 400
    ? clearRejectedAdminFilters(params, query.error.apiError?.fieldErrors?.map(({ field }) => field) ?? [])
    : null;

  if (location.key !== noticeLocationKey) {
    // Restore history and same-route links, without overwriting keystrokes during a router transition.
    if (navigation !== 'REPLACE' || !location.state?.editingFilter) {
      setComposition(null);
      setFilterText(searchParams.get('find') ?? '');
    }
    setNoticeLocationKey(location.key);
    setNotice(notice?.entryKey === null ? { ...notice, entryKey: location.key } : null);
    setStatusText('');
  }

  // The region is present before its text changes. Clearing first also announces repeated messages.
  useEffect(() => {
    const timer = window.setTimeout(() => setStatusText(notice?.text ?? ''), 0);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Consume navigation feedback so Back/Forward or reloading cannot replay it.
  useEffect(() => {
    if (incomingMessage) {
      headingRef.current?.focus({ preventScroll: true });
      navigate(
        { pathname: location.pathname, search: location.search, hash: location.hash },
        { replace: true, state: null }
      );
    }
  }, [incomingMessage, location.hash, location.pathname, location.search, navigate]);

  if (forbidden || (failed && query.error instanceof ApiRequestError && query.error.status === 403)) {
    return <ForbiddenPage />;
  }

  const focusHeading = () => headingRef.current?.focus();
  const changePage = (page: number, replace = false) => {
    setSearchParams(adminMovieListSearchParams({ ...params, page }, filter), { replace });
    focusHeading();
  };
  const changeStatus = (status: MovieStatus | null) => {
    setSearchParams(adminMovieListSearchParams({ ...params, status, page: 1 }, filter), { replace: true });
  };

  let content: ReactNode;
  if (rejected) {
    content = <Navigate replace to={{ search: `?${adminMovieListSearchParams(rejected, filter).toString()}` }} />;
  } else if (failed) {
    content = <ErrorState error={query.error} isRetrying={query.isFetching}
      onRetry={() => {
        focusHeading();
        void query.refetch();
      }} title={strings.catalog.titlesLoadFailed} />;
  } else if (!query.data || query.isPlaceholderData) {
    const label = query.isPlaceholderData ? strings.common.loadingNextPage : strings.catalog.loadingAdminTitles;
    content = <LoadingState label={label} />;
  } else if (query.data.items.length > 0) {
    content = (
      <>
        {matches.length > 0
          ? <AdminCatalogTable movies={matches} returnTo={returnTo}
              onArchive={(movie, trigger) => setSelected(current => current ?? { movie, trigger })} />
          : <EmptyState title={t.noMatches} />}
        <Pagination numberedOnMobile onPageChange={changePage}
          page={params.page} totalPages={query.data.page.totalPages} />
      </>
    );
  } else if (query.data.page.totalElements > 0) {
    content = <EmptyState description={strings.common.pageEnded(query.data.page.totalPages)}
      title={strings.common.pageMissing}>
      <Button variant="secondary" onClick={() => changePage(query.data.page.totalPages, true)}>
        {strings.common.lastPage}
      </Button>
    </EmptyState>;
  } else if (params.status !== null) {
    content = <EmptyState description={strings.catalog.tryStatus} title={strings.catalog.noStatusMatches}>
      <Button variant="secondary" onClick={() => {
        changeStatus(null);
        focusHeading();
      }}>{strings.catalog.showAll}</Button>
    </EmptyState>;
  } else {
    content = <EmptyState description={strings.catalog.createFirst} title={strings.catalog.noTitles} />;
  }

  return (
    <section aria-labelledby="admin-movies-heading" className="studio-catalog">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-page font-semibold text-text" id="admin-movies-heading" ref={headingRef} tabIndex={-1}>
          {t.library}
        </h1>
        <LinkButton state={{ returnTo }} to="/admin/titles/new">
          <span aria-hidden="true" className="mr-2 text-lg leading-none">+</span>{strings.catalog.newTitle}
        </LinkButton>
      </div>
      <p aria-atomic="true" aria-label={strings.catalog.adminUpdates}
        className={notice ? 'rounded-panel border border-line bg-surface p-3 text-metadata text-success' : 'sr-only'}
        role="status">
        {statusText}
      </p>
      <div className="studio-tools">
        <div className="studio-search">
          <label>{t.find}
            <TextInput type="search" maxLength={255} ref={search} value={composition ?? filter}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={event => {
                composing.current = false;
                setFilter(event.currentTarget.value);
              }}
              onChange={event => {
                if (composing.current) setComposition(event.target.value);
                else setFilter(event.target.value);
              }}
              placeholder={t.placeholder} />
          </label>
          {filter && <Button variant="ghost" size="icon" aria-label={t.clear} title={t.clear} onClick={() => {
            setFilter('');
            search.current?.focus();
          }}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18">
              <path d="m4 4 10 10M4 14 14 4" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          </Button>}
        </div>
        <label>{strings.catalog.sort}
          <Select onChange={event => {
            const sort = event.target.value === 'title' ? 'title' : 'latest';
            setSearchParams(adminMovieListSearchParams({ ...params, sort, page: 1 }, filter), { replace: true });
          }} value={params.sort}>
            <option value="latest">{strings.catalog.latest}</option>
            <option value="title">{t.alphabetical}</option>
          </Select>
        </label>
      </div>
      <div className="studio-tools studio-filters">
        <div aria-label={strings.catalog.movieStatus} className="flex flex-wrap gap-2" role="group">
          {STATUS_FILTERS.map(({ label, value }) => <Button aria-pressed={params.status === value}
            className="yuume-status-filter" variant="secondary" key={label} onClick={() => changeStatus(value)}>
            {label}
          </Button>)}
        </div>
        <p className="studio-count text-xs text-text-muted empty:sr-only" role="status">
          {!failed && !query.isPlaceholderData && query.data?.items.length
            ? t.matches(matches.length, query.data.items.length) : ''}
        </p>
        <Button variant="ghost" size="compact" onClick={() => {
          setSearchParams({}, { replace: true });
          focusHeading();
        }}>{t.reset}</Button>
      </div>
      {content}
      {selected ? <ArchiveMovieDialog key={selected.movie.id} movie={selected.movie}
        onArchived={message => {
          setStatusText('');
          setNotice({ text: message, entryKey: location.key });
          setSelected(null);
        }}
        onClose={() => setSelected(null)}
        onForbidden={() => {
          setSelected(null);
          setForbidden(true);
        }}
        returnFocusTo={selected.trigger} /> : null}
    </section>
  );
}

function savedMessage(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || !('message' in state)) return null;
  return state.message === revisionText.unchanged || state.message === strings.catalog.created
    || state.message === strings.catalog.updated ? state.message : null;
}
