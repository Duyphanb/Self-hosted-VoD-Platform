import { vietnameseStrings as strings } from '../../../strings/vi';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Select } from '../../../components/Primitives';
import { Pagination } from '../../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { adminMovieListSearchParams, clearRejectedAdminFilters, parseAdminMovieListParams, toAdminMovieListQuery } from '../adminMovieListParams';
import { useAdminMovies } from '../adminMovieQueries';
import { ArchiveMovieDialog } from '../components/ArchiveMovieDialog';
import { MovieStatusBadge, VideoStatusBadge } from '../components/MovieStatusBadges';
import { type MovieStatus, type MovieSummary } from '../moviesApi';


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
  const headingRef = useRef<HTMLHeadingElement>(null);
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

  const focusHeading = () => headingRef.current?.focus({ preventScroll: true });
  const changePage = (page: number, replace = false) => {
    setSearchParams(adminMovieListSearchParams({ ...params, page }), { replace });
    focusHeading();
  };
  const changeStatus = (status: MovieStatus | null) => {
    setSearchParams(adminMovieListSearchParams({ ...params, status, page: 1 }), { replace: true });
  };

  let content: ReactNode;
  if (rejected) {
    content = <Navigate replace to={{ search: `?${adminMovieListSearchParams(rejected).toString()}` }} />;
  } else if (failed) {
    content = <ErrorState error={query.error} isRetrying={query.isFetching}
      onRetry={() => {
        focusHeading();
        void query.refetch();
      }} title={strings.catalog.titlesLoadFailed} />;
  } else if (!query.data) {
    content = <LoadingState label={strings.catalog.loadingAdminTitles} />;
  } else if (query.data.items.length > 0) {
    content = (
      <div
        aria-busy={query.isPlaceholderData}
        className="grid grid-cols-[minmax(0,1fr)] gap-6"
      >
        {/* A wide table scrolls in its own region instead of the page (UI-BRIEF section 7). */}
        <div className="overflow-x-auto">
          <table role="table" className="block w-full border-separate border-spacing-0 text-left text-sm md:table">
            <caption className="sr-only">{strings.catalog.adminCaption}</caption>
            <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
              <tr role="row">
                {[
                  strings.catalog.title, strings.catalog.year, strings.catalog.genres,
                  strings.catalog.status, strings.catalog.video, strings.catalog.actions
                ].map(label => (
                  <th role="columnheader" className="border-b border-line p-3" key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup" className="grid gap-4 md:table-row-group">
              {query.data.items.map((movie) => (
                <tr role="row" className="grid gap-3 rounded-panel border border-line bg-surface p-4 md:table-row"
                  key={movie.id}>
                  <td role="cell" className="min-w-0 break-words md:p-3">
                    <Link
                      className="inline-block min-h-6 min-w-6 max-w-full break-words font-semibold text-accent"
                      state={{ returnTo }}
                      to={`/admin/titles/${movie.id}/edit`}
                    >
                      {movie.title}
                    </Link>
                  </td>
                  <td role="cell" className="md:p-3">
                    <span className="text-text-muted md:hidden">{strings.catalog.yearLabel} </span>
                    {movie.releaseYear === null
                      ? strings.common.unspecified : strings.common.formatYear(movie.releaseYear)}
                  </td>
                  <td role="cell" className="break-words md:p-3">
                    <span className="text-text-muted md:hidden">{strings.catalog.genreLabel} </span>
                    {movie.genres.join(' · ') || strings.catalog.genreUnlisted}
                  </td>
                  <td role="cell" className="md:p-3">
                    <span className="text-text-muted md:hidden">{strings.catalog.statusLabel} </span>
                    <MovieStatusBadge status={movie.status} />
                  </td>
                  <td role="cell" className="md:p-3">
                    <span className="text-text-muted md:hidden">{strings.catalog.videoLabel} </span>
                    <VideoStatusBadge status={movie.videoStatus} />
                  </td>
                  <td role="cell" className="md:p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      {movie.status === 'PUBLISHED' ? (
                        // The viewer page is published-only for every role (ADR-013 D3).
                        <LinkButton aria-label={strings.catalog.viewAction(movie.title)}
                          size="compact" variant="ghost" to={`/titles/${movie.id}`}>
                          {strings.catalog.view}
                        </LinkButton>
                      ) : null}
                      <LinkButton
                        aria-label={strings.catalog.editAction(movie.title)}
                        size="compact" variant="ghost"
                        state={{ returnTo }}
                        to={`/admin/titles/${movie.id}/edit`}
                      >
                        {strings.catalog.edit}
                      </LinkButton>
                      {movie.contentType === 'MOVIE' ? <LinkButton
                        aria-label={strings.upload.forTitle(movie.title)}
                        size="compact" variant="ghost"
                        state={{ returnTo }}
                        to={`/admin/titles/${movie.id}/video`}
                      >
                        {strings.upload.heading}
                      </LinkButton> : <LinkButton
                        size="compact" variant="ghost"
                        to={`/admin/titles/${movie.id}/episodes`}
                      >
                        {strings.admin.episodes}
                      </LinkButton>}
                      {movie.status !== 'ARCHIVED' ? (
                        <Button
                          aria-label={strings.catalog.archiveAction(movie.title)}
                          size="compact" variant="danger"
                          disabled={query.isPlaceholderData}
                          onClick={(event) => {
                            const trigger = event.currentTarget;
                            setSelected((current) => current ?? { movie, trigger });
                          }}
                          type="button"
                        >{strings.catalog.archive}</Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination onPageChange={changePage} page={params.page} totalPages={query.data.page.totalPages} />
      </div>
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
    <section aria-labelledby="admin-movies-heading" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-page font-semibold text-text" id="admin-movies-heading" ref={headingRef} tabIndex={-1}>
          {strings.catalog.titles}
        </h1>
        <LinkButton state={{ returnTo }} to="/admin/titles/new">{strings.catalog.newTitle}</LinkButton>
      </div>
      <p aria-atomic="true" aria-label={strings.catalog.adminUpdates}
        className={notice ? 'rounded-panel border border-line bg-surface p-3 text-metadata text-success' : 'sr-only'}
        role="status">
        {statusText}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div aria-label={strings.catalog.movieStatus} className="flex flex-wrap gap-2" role="group">
          {STATUS_FILTERS.map(({ label, value }) => <Button aria-pressed={params.status === value}
            className="yuume-status-filter" variant="secondary" key={label} onClick={() => changeStatus(value)}>
            {label}
          </Button>)}
        </div>
        <label className="text-sm text-text">
          {strings.catalog.sort}
          <Select className="mt-1" onChange={event => {
            const sort = event.target.value === 'title' ? 'title' : 'latest';
            setSearchParams(adminMovieListSearchParams({ ...params, sort, page: 1 }), { replace: true });
          }} value={params.sort}>
            <option value="latest">{strings.catalog.latest}</option>
            <option value="title">{strings.catalog.title}</option>
          </Select>
        </label>
      </div>
      {/* A persistent status region outside the busy list announces the wait without moving focus. */}
      <p className="text-metadata text-text-muted" role="status">
        {query.isPlaceholderData ? strings.common.loadingNextPage : ''}
      </p>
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
  return state.message === strings.catalog.created || state.message === strings.catalog.updated ? state.message : null;
}
