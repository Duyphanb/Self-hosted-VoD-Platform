import { vi } from '../../../strings/vi';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../../components/buttonStyles';
import { Pagination } from '../../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { adminMovieListSearchParams, clearRejectedAdminFilters, parseAdminMovieListParams, toAdminMovieListQuery } from '../adminMovieListParams';
import { useAdminMovies } from '../adminMovieQueries';
import { ArchiveMovieDialog } from '../components/ArchiveMovieDialog';
import { MovieStatusBadge, VideoStatusBadge } from '../components/MovieStatusBadges';
import { type MovieStatus, type MovieSummary } from '../moviesApi';

const catalogAdminCopy = vi.admin;

type Notice = { text: string; entryKey: string | null } | null;
const rowLink = 'inline-flex min-h-6 min-w-6 items-center font-medium text-sky-300';
const STATUS_FILTERS: ReadonlyArray<{ label: string; value: MovieStatus | null }> = [
  { label: vi.catalog.all, value: null }, { label: vi.catalog.draft, value: 'DRAFT' },
  { label: vi.catalog.published, value: 'PUBLISHED' }, { label: vi.catalog.archived, value: 'ARCHIVED' }
];

export function AdminMovieListPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const params = useMemo(() => parseAdminMovieListParams(searchParams), [searchParams]);
  const query = useAdminMovies(toAdminMovieListQuery(params));
  const location = useLocation();
  const navigate = useNavigate();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const incomingMessage = savedMessage(location.state);
  const [notice, setNotice] = useState<Notice>(() => incomingMessage ? { text: incomingMessage, entryKey: null } : null);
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
      navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state: null });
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
    content = <ErrorState error={query.error} isRetrying={query.isFetching} onRetry={() => { focusHeading(); void query.refetch(); }} title={vi.catalog.titlesLoadFailed} />;
  } else if (!query.data) {
    content = <LoadingState label={vi.catalog.loadingAdminTitles} />;
  } else if (query.data.items.length > 0) {
    content = (
      <div
        aria-busy={query.isPlaceholderData}
        className="grid grid-cols-[minmax(0,1fr)] gap-6"
      >
        {/* A wide table scrolls in its own region instead of the page (UI-BRIEF section 7). */}
        <div className="overflow-x-auto">
          <table className="block w-full border-separate border-spacing-0 text-left text-sm md:table">
            <caption className="sr-only">{vi.catalog.adminCaption}</caption>
            <thead className="sr-only md:not-sr-only md:table-header-group">
              <tr>{[vi.catalog.title, vi.catalog.year, vi.catalog.genres, vi.catalog.status, vi.catalog.video, vi.catalog.actions].map((label) => <th className="border-b border-slate-700 p-3" key={label} scope="col">{label}</th>)}</tr>
            </thead>
            <tbody className="grid gap-4 md:table-row-group">
              {query.data.items.map((movie) => (
                <tr className="grid gap-3 rounded-lg border border-slate-700 bg-slate-900 p-4 md:table-row" key={movie.id}>
                  <td className="min-w-0 break-words md:p-3">
                    <Link
                      className="inline-flex min-h-6 min-w-6 items-center font-semibold text-sky-300"
                      state={{ returnTo }}
                      to={`/admin/titles/${movie.id}/edit`}
                    >
                      {movie.title}
                    </Link>
                  </td>
                  <td className="md:p-3">
                    <span className="text-slate-400 md:hidden">{vi.catalog.yearLabel} </span>
                    {movie.releaseYear === null ? vi.common.unspecified : vi.common.formatYear(movie.releaseYear)}
                  </td>
                  <td className="break-words md:p-3"><span className="text-slate-400 md:hidden">{vi.catalog.genreLabel} </span>{movie.genres.join(' · ') || vi.catalog.genreUnlisted}</td>
                  <td className="md:p-3"><span className="text-slate-400 md:hidden">{vi.catalog.statusLabel} </span><MovieStatusBadge status={movie.status} /></td>
                  <td className="md:p-3"><span className="text-slate-400 md:hidden">{vi.catalog.videoLabel} </span><VideoStatusBadge status={movie.videoStatus} /></td>
                  <td className="md:p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      {movie.status === 'PUBLISHED' ? (
                        // The viewer page is published-only for every role (ADR-013 D3).
                        <Link aria-label={vi.catalog.viewAction(movie.title)} className={rowLink} to={`/titles/${movie.id}`}>
                          {vi.catalog.view}
                        </Link>
                      ) : null}
                      <Link
                        aria-label={vi.catalog.editAction(movie.title)}
                        className={rowLink}
                        state={{ returnTo }}
                        to={`/admin/titles/${movie.id}/edit`}
                      >
                        {vi.catalog.edit}
                      </Link>
                      {movie.contentType === 'MOVIE' ? <Link
                        aria-label={vi.upload.forTitle(movie.title)}
                        className={rowLink}
                        state={{ returnTo }}
                        to={`/admin/titles/${movie.id}/video`}
                      >
                        {vi.upload.heading}
                      </Link> : <Link
                        className={rowLink}
                        to={`/admin/titles/${movie.id}/episodes`}
                      >
                        {catalogAdminCopy.episodes}
                      </Link>}
                      {movie.status !== 'ARCHIVED' ? (
                        <button
                          aria-label={vi.catalog.archiveAction(movie.title)}
                          className="inline-flex min-h-6 min-w-6 items-center font-medium text-rose-300 disabled:text-disabled-text"
                          disabled={query.isPlaceholderData}
                          onClick={(event) => {
                            const trigger = event.currentTarget;
                            setSelected((current) => current ?? { movie, trigger });
                          }}
                          type="button"
                        >{vi.catalog.archive}</button>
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
    content = <EmptyState description={vi.common.pageEnded(query.data.page.totalPages)} title={vi.common.pageMissing}><button className={secondaryButtonClass} onClick={() => changePage(query.data.page.totalPages, true)} type="button">{vi.common.lastPage}</button></EmptyState>;
  } else if (params.status !== null) {
    content = <EmptyState description={vi.catalog.tryStatus} title={vi.catalog.noStatusMatches}><button className={secondaryButtonClass} onClick={() => { changeStatus(null); focusHeading(); }} type="button">{vi.catalog.showAll}</button></EmptyState>;
  } else {
    content = <EmptyState description={vi.catalog.createFirst} title={vi.catalog.noTitles} />;
  }

  return (
    <section aria-labelledby="admin-movies-heading" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-semibold text-white" id="admin-movies-heading" ref={headingRef} tabIndex={-1}>{vi.catalog.titles}</h1>
        <Link className={primaryButtonClass} state={{ returnTo }} to="/admin/titles/new">{vi.catalog.newTitle}</Link>
      </div>
      <p aria-atomic="true" aria-label={vi.catalog.adminUpdates} className={notice ? 'rounded-md border border-emerald-700 bg-emerald-950/50 p-3 text-sm text-emerald-200' : 'sr-only'} role="status">{statusText}</p>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div aria-label={vi.catalog.movieStatus} className="flex flex-wrap gap-2" role="group">
          {STATUS_FILTERS.map(({ label, value }) => <button aria-pressed={params.status === value} className={secondaryButtonClass} key={label} onClick={() => changeStatus(value)} type="button">{label}</button>)}
        </div>
        <label className="text-sm text-slate-300">{vi.catalog.sort}{' '}<select className="rounded-md border border-slate-600 bg-slate-900 p-2 text-white" onChange={(event) => setSearchParams(adminMovieListSearchParams({ ...params, sort: event.target.value === 'title' ? 'title' : 'latest', page: 1 }), { replace: true })} value={params.sort}><option value="latest">{vi.catalog.latest}</option><option value="title">{vi.catalog.title}</option></select></label>
      </div>
      {/* A persistent status region outside the busy list announces the wait without moving focus. */}
      <p className="text-metadata text-text-muted" role="status">
        {query.isPlaceholderData ? vi.common.loadingNextPage : ''}
      </p>
      {content}
      {selected ? <ArchiveMovieDialog key={selected.movie.id} movie={selected.movie} onArchived={(message) => { setStatusText(''); setNotice({ text: message, entryKey: location.key }); setSelected(null); }} onClose={() => setSelected(null)} onForbidden={() => { setSelected(null); setForbidden(true); }} returnFocusTo={selected.trigger} /> : null}
    </section>
  );
}

function savedMessage(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || !('message' in state)) return null;
  return state.message === vi.catalog.created || state.message === vi.catalog.updated ? state.message : null;
}
