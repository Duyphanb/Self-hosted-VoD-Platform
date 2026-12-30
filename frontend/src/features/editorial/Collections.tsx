import { useRef, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Pagination } from '../../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { ApiRequestError } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { editorial as copy } from '../../strings/editorial';
import { MovieCard } from '../movies/components/MovieCard';
import type { MovieDetail } from '../movies/moviesApi';
import { ProtectedImage } from '../movies/components/ProtectedImage';
import { PosterArt } from '../movies/components/PosterArt';
import { decodeChips, decodeDetail, decodeDirectory, useEditorial } from './editorial';

function usePage(key = 'page') {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? '';
  const page = /^\d+$/.test(value) && Number(value) <= 10000 ? Number(value) : 0;
  const region = useRef<HTMLDivElement>(null);
  function go(next: number) {
    region.current?.focus();
    const updated = new URLSearchParams(params);
    if (next) updated.set(key, String(next));
    else updated.delete(key);
    setParams(updated);
  }
  return { page, go, region };
}

type Page = { items: unknown[]; page: number; totalElements: number; size: number };

function Results({ data, go, children }: { data: Page; go: (index: number) => void; children: ReactNode }) {
  if (!data.items.length) return data.page ? <EmptyState title={copy.pastEnd}>
    <Button onClick={() => go(0)}>{copy.first}</Button>
  </EmptyState> : <EmptyState title={copy.empty} />;
  return <>
    {children}
    <Pagination page={data.page + 1} totalPages={Math.min(10001, Math.ceil(data.totalElements / data.size))}
      onPageChange={next => go(next - 1)} />
  </>;
}

type Request = { error: unknown; isFetching: boolean; refetch: () => Promise<unknown> };

function Pending({ query }: { query: Request }) {
  const target = useRef<HTMLDivElement>(null);
  return <div ref={target} tabIndex={-1}>
    {query.error ? <ErrorState title={copy.failed} error={query.error} isRetrying={query.isFetching}
      onRetry={() => {
        target.current?.parentElement?.focus({ preventScroll: true });
        void query.refetch();
      }} /> : <LoadingState label={copy.loading} />}
  </div>;
}

const panel = 'grid min-w-0 grid-cols-1 gap-6 [overflow-wrap:anywhere]';
const title = 'text-3xl font-semibold';

export function CollectionsPage() {
  const { page, go, region } = usePage();
  const query = useEditorial('/collections', decodeDirectory, page);
  const { data } = query;
  return <div ref={region} tabIndex={-1} className={panel}>
    <h1 className={title}>{copy.collections}</h1>
    {!data || query.error ? <Pending query={query} /> : <Results data={data} go={go}>
      <ul className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {data.items.map(item => <li key={item.id}>
          <Link className="group grid gap-2 rounded-panel" to={`/collections/${item.id}`}>
            <div className="grid aspect-[8/3] grid-cols-4 gap-0.5 overflow-hidden rounded-panel bg-surface">
              {Array.from({ length: Math.min(4, item.visibleCount) }, (_, index) => {
                const posterImage = item.posters[index];
                return <PosterArt key={index} showTitle={false} movie={{
                  id: posterImage?.grant.ownerId ?? item.id + index, title: item.name, posterImage,
                  genres: [], releaseYear: null
                }} />;
              })}
            </div>
            <h2 className="text-xl font-semibold group-hover:text-accent">{item.name}</h2>
            <span className="text-sm text-text-muted">{copy.count(item.visibleCount)}</span>
          </Link>
        </li>)}
      </ul>
    </Results>}
  </div>;
}

function Missing() {
  return <NotFoundPage title={copy.missing} link={{ to: '/collections', label: copy.collections }} />;
}

export function CollectionPage() {
  const id = useParams().id?.toLowerCase();
  return isCanonicalUuid(id) ? <Detail id={id} key={id} /> : <Missing />;
}

function Detail({ id }: { id: string }) {
  const { page, go, region } = usePage();
  const query = useEditorial('/collections/' + id, decodeDetail, page);
  const { data, error } = query;
  if (data && data.id !== id) return <Missing />;
  if (error instanceof ApiRequestError && error.status === 404) return <Missing />;
  return <div ref={region} tabIndex={-1} className={panel}>
    <Link className="w-fit text-accent hover:underline" to="/collections">← {copy.collections}</Link>
    <h1 className={title}>{!error && data ? data.name : copy.collection}</h1>
    {!data || error ? <Pending query={query} /> : <>
      {data.description && <p className="max-w-prose whitespace-pre-line">{data.description}</p>}
      <p className="text-text-muted">{copy.count(data.visibleCount)}</p>
      <Results data={data.members} go={go}>
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {data.members.items.map(movie => <li key={movie.id}><MovieCard movie={movie} /></li>)}
        </ul>
      </Results>
    </>}
  </div>;
}

export function CollectionChips({ movie }: { movie: MovieDetail }) {
  const { id: titleId, backdropImage, posterImage } = movie;
  const { page, go, region } = usePage('collectionsPage');
  const query = useEditorial(`/titles/${titleId}/collections`, decodeChips, page);
  const { data, error } = query;
  if ((!error && data?.totalElements === 0 && !page) || (error instanceof ApiRequestError && error.status === 404)) {
    return null;
  }
  // Optional membership often resolves to nothing. Keep its pending line compact above the similar titles.
  if (!data && !error) return <div role="region" aria-label={copy.belongsTo} ref={region} tabIndex={-1}>
    <p role="status" className="text-sm text-text-muted">{copy.loading}</p>
  </div>;
  return <div role="region" aria-label={copy.belongsTo} className={panel} ref={region} tabIndex={-1}>
    <h2 className="text-xl font-semibold">{copy.belongsTo}</h2>
    {!data || error ? <Pending query={query} /> : <Results data={data} go={go}>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.items.map(chip => <li key={chip.id}>
          <Link className="viewer-card flex h-full items-center gap-3 border border-line bg-surface p-2
            hover:border-accent" to={`/collections/${chip.id}`}>
            <span aria-hidden="true" className="relative grid aspect-video w-24 shrink-0 place-items-center
              overflow-hidden rounded-control bg-gradient-to-br from-rose-800 to-violet-950">
              <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.5" className="size-7">
                <rect x="3" y="9" width="18" height="12" rx="2" />
                <path d="M5 6h14M8 3h8" />
              </svg>
              {backdropImage ? <ProtectedImage art={backdropImage} fallback={posterImage} />
                : posterImage && <ProtectedImage art={posterImage} />}
            </span>
            <span className="min-w-0 grow font-semibold">{chip.name}</span>
            <span className="mr-1 text-accent" aria-hidden="true">→</span>
          </Link>
        </li>)}
      </ul>
    </Results>}
  </div>;
}
