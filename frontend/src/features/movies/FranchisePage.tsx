import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../components/buttonStyles';
import { ErrorState, LoadingState } from '../../components/StateViews';
import { ApiRequestError } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { PosterArt } from './components/PosterArt';
import { movieKeys } from './moviesApi';
import { getParts, type PartOrder } from './seriesApi';

const t = strings.series;

export function FranchisePage() {
  const id = (useParams().franchiseId ?? '').toLowerCase();
  return isCanonicalUuid(id) ? <FranchiseParts id={id} /> : <NotFoundPage />;
}

export function FranchiseParts({ id, current }: { id: string; current?: string }) {
  const apiClient = useApiClient();
  const [params, change] = useSearchParams();
  const order = !current && params.get('order') === 'release' ? 'release' : 'viewing';
  const parts = useQuery({
    queryKey: [...movieKeys.all, 'parts', id, order],
    queryFn: ({ signal }) => getParts(apiClient, id, order, signal),
    gcTime: 0
  });
  if (parts.error instanceof ApiRequestError && parts.error.status === 404) {
    return current ? null : <NotFoundPage />;
  }
  const heading = current ? <div className="flex flex-wrap items-center justify-between gap-2">
    <h2 className="text-xl font-semibold">{t.parts}</h2>
    <Link className="rounded-control py-1 text-accent hover:underline focus-visible:ring-2" to={`/franchises/${id}`}>{t.allParts} →</Link>
  </div> : <>
    <h1 className="text-3xl font-bold">{parts.data?.name ?? t.franchise}</h1>
    {parts.data?.description && <p className="max-w-prose text-text-muted">{parts.data.description}</p>}
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t.order}>
      {(['viewing', 'release'] as PartOrder[]).map(key => <button type="button" key={key}
        aria-pressed={key === order} className={order === key ? primaryButtonClass : secondaryButtonClass}
        onClick={() => change({ order: key })}>{t[key]}</button>)}
      {parts.data && <span className="ml-auto text-text-muted">{t.total(parts.data.items.length)}</span>}
    </div>
  </>;
  return <section className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
    {heading}
    {parts.isError ? <ErrorState title={t.failed} error={parts.error} onRetry={() => void parts.refetch()} />
      : !parts.data ? <LoadingState label={t.loading}>
          {current && <div className="flex h-96 gap-3 overflow-hidden">
            {[1, 2, 3, 4].map(i => <span key={i} className="h-60 w-40 shrink-0 rounded-lg bg-surface" />)}
          </div>}
        </LoadingState>
      : !parts.data.items.length ? <p>{t.empty}</p>
      : current ? <PartStrip items={parts.data.items} current={current} />
      : <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
        {parts.data.items.map(item => <li key={item.id} className="min-w-0">
          <Link className="group grid grid-cols-1 gap-1 rounded-lg" to={`/titles/${item.id}`}>
            <div className="relative">
              <PosterArt movie={item} className="rounded-lg" />
              <span className="absolute left-1 top-1 rounded bg-black/90 px-2 py-1 text-xs text-white">
                {t.position(item.franchise.order)}
              </span>
            </div>
            <strong className="group-hover:text-accent-hover">{item.partLabel || item.title}</strong>
            {item.partLabel && <span>{item.title}</span>}
            <span className="text-sm text-text-muted">
              {strings.partRoles[item.role]} · {item.releaseYear ?? strings.common.unspecified}
            </span>
          </Link>
        </li>)}
      </ul>}
  </section>;
}

function PartStrip({ items, current }: {
  items: Awaited<ReturnType<typeof getParts>>['items']; current: string;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const strip = list.current!;
    const measure = () => setOverflow(strip.scrollWidth > strip.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(measure);
    resize.observe(strip);
    return () => resize.disconnect();
  }, [items]);
  function scroll(direction: number) {
    const strip = list.current!;
    strip.scrollBy({ left: direction * strip.clientWidth * 0.8 });
  }
  return <>
    {/* UI-BRIEF §7 requires wrapping cards at 320 CSS px. */}
    <ul ref={list} aria-label={t.viewing}
      className="grid grid-cols-2 gap-3 p-1 min-[321px]:flex min-[321px]:overflow-x-auto">
      {items.map(item => <li key={item.id} className="min-w-0 min-[321px]:w-40 xl:w-44 min-[321px]:shrink-0">
        <Link className="viewer-card grid content-start gap-1 p-1 text-sm aria-[current=page]:ring-2 ring-accent"
          aria-current={item.id === current ? 'page' : undefined} to={`/titles/${item.id}`}>
          <PosterArt movie={item} showTitle={false} className="rounded-lg" />
          <strong>{item.title}</strong>
          {item.partLabel && <span>{item.partLabel}</span>}
          <span className="text-xs text-text-muted">{t.position(item.franchise.order)}</span>
          {item.id === current && <span className="text-accent">{t.current}</span>}
          <span className="text-sm text-text-muted">{strings.partRoles[item.role]}</span>
        </Link>
      </li>)}
    </ul>
    {overflow && <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={secondaryButtonClass} onClick={() => scroll(-1)}>← {t.earlier}</button>
      <button type="button" className={secondaryButtonClass} onClick={() => scroll(1)}>{t.later} →</button>
    </div>}
  </>;
}
