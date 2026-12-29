import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../components/Button';
import { Pagination } from '../../components/Pagination';
import { Select } from '../../components/Primitives';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { ApiRequestError } from '../../lib/api/client';
import { MAX_LIST_PAGE, parseListPage } from '../../lib/pagination';
import { isCanonicalUuid } from '../../lib/uuid';
import { ForbiddenPage } from '../../pages/AccessPages';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { MovieStatusBadge } from '../movies/components/MovieStatusBadges';
import { MOVIE_STATUSES } from '../movies/moviesApi';
import { listCollections, openEditor } from './editorialApi';
import { EditorialEditor } from './EditorialEditor';
import { editorial as t } from './editorialStrings';

export function AdminEditorialPage() {
  const { editor } = useParams();
  const { generation } = useAuth();
  if (editor && editor !== 'home' && editor !== 'new' && !isCanonicalUuid(editor)) return <NotFoundPage />;
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5" key={generation}>
    {editor ? <EditorRequest key={editor} editor={editor} /> : <Directory />}
  </div>;
}

function Directory() {
  const apiClient = useApiClient();
  const [search, setSearch] = useSearchParams();
  const heading = useRef<HTMLHeadingElement>(null);
  const page = parseListPage(search.get('page'));
  const status = MOVIE_STATUSES.find(value => value === search.get('status')) ?? null;
  const query = useQuery({
    queryKey: ['admin-editorial', 'list', status, page],
    queryFn: ({ signal }) => listCollections(apiClient, page - 1, status, signal)
  });
  if (query.error instanceof ApiRequestError && query.error.status === 403) return <ForbiddenPage />;
  const update = (nextPage: number, filter: string | null) => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (nextPage > 1) params.set('page', String(nextPage));
    setSearch(params);
    heading.current?.focus();
  };
  const target = (editor: string) => ({ pathname: `/admin/collections/${editor}`, search: search.toString() });
  return <>
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="grid min-w-0 flex-1 basis-72 gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-section font-semibold sm:text-3xl">{t.title}</h1>
        <p className="text-metadata text-text-muted">{t.directoryHelp}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <LinkButton variant="secondary" to={target('home')}>{t.home}</LinkButton>
        <LinkButton to={target('new')}>{t.new}</LinkButton>
      </div>
    </div>
    <label className="grid max-w-xs gap-2 text-metadata">
      {strings.admin.status}
      <Select value={status ?? ''} onChange={event => update(1, event.target.value)}>
        <option value="">{strings.catalog.all}</option>
        <option value="DRAFT">{strings.catalog.draft}</option>
        <option value="PUBLISHED">{strings.catalog.published}</option>
        <option value="ARCHIVED">{strings.catalog.archived}</option>
      </Select>
    </label>
    {query.isError ? <ErrorState title={strings.admin.loadError} error={query.error}
      isRetrying={query.isFetching} onRetry={() => void query.refetch()} />
      : !query.data ? <LoadingState label={strings.admin.loading} />
        : !query.data.items.length ? <EmptyState title={t.nothing}>
          {(page > 1 || status) && <Button onClick={() => update(1, null)}>{strings.catalog.showAll}</Button>}
        </EmptyState> : <>
          <ul className="grid divide-y divide-line rounded-panel border border-line bg-surface px-4">
            {query.data.items.map(item =>
              <li key={item.id} className="flex flex-wrap items-center gap-3 py-3">
                <Link to={target(item.id)}
                  className="min-h-6 min-w-0 flex-1 basis-60 font-semibold text-accent [overflow-wrap:anywhere]">
                  {item.name}
                </Link>
                <span className="text-metadata text-text-muted">{t.count(item.titleIds.length)}</span>
                <MovieStatusBadge status={item.status} />
              </li>)}
          </ul>
          <Pagination page={page} totalPages={Math.min(MAX_LIST_PAGE, Math.ceil(query.data.totalElements / 20))}
            onPageChange={next => update(next, status)} />
        </>}
  </>;
}

function EditorRequest({ editor }: { editor: string }) {
  const apiClient = useApiClient();
  const [search] = useSearchParams();
  const query = useQuery({
    queryKey: ['admin-editorial', 'edit', editor],
    queryFn: ({ signal }) => openEditor(apiClient, editor, signal),
    // Only a fresh GET or an explicit reload can initialize a replacement edit.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false
  });
  if (query.error instanceof ApiRequestError && query.error.status === 403) return <ForbiddenPage />;
  return <>
    <Link className="min-h-6 w-fit text-metadata font-semibold text-accent hover:underline"
      to={{ pathname: '/admin/collections', search: search.toString() }}>
      <span aria-hidden="true">← </span>{t.back}
    </Link>
    {query.isError ? <ErrorState title={strings.admin.loadError} error={query.error} headingLevel={1}
      isRetrying={query.isFetching} onRetry={() => void query.refetch()} />
      : query.isPending ? <LoadingState label={strings.admin.loading} />
        : <EditorialEditor key={query.dataUpdatedAt} initial={query.data} reload={() => void query.refetch()}
          reloading={query.isFetching} />}
  </>;
}
