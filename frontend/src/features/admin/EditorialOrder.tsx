import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { ApiRequestError } from '../../lib/api/client';
import { Button } from '../../components/Button';
import { OrderControls } from '../../components/OrderControls';
import { Select } from '../../components/Primitives';
import { ErrorState } from '../../components/StateViews';
import { MAX_LIST_PAGE } from '../../lib/pagination';
import { order } from '../../strings/order';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { movedOrder } from '../movies/catalogAdminApi';
import { AdminPoster } from '../movies/components/AdminPoster';
import { MovieStatusBadge } from '../movies/components/MovieStatusBadges';
import { choices, type Choice, type Source } from './editorialApi';
import { editorial as t } from './editorialStrings';

function useChoices(source: Source, needed: string[]) {
  const apiClient = useApiClient();
  const enabled = source !== 'visible' || needed.length > 0;
  const { data, error, hasNextPage, isPending, isFetching, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: ['admin-editorial', 'choices', source],
    initialPageParam: 0,
    enabled,
    queryFn: ({ pageParam, signal }) => choices(apiClient, source, pageParam, signal),
    getNextPageParam: (last, pages) => pages.length < Math.min(last.totalPages, MAX_LIST_PAGE)
      ? pages.length : undefined
  });
  const items = useMemo(() => {
    const entries = new Map(data?.pages.flatMap(page => page.items.map(item => [item.id, item] as const)));
    const byName = new Map<string, number>();
    for (const { label } of entries.values()) byName.set(label, (byName.get(label) ?? 0) + 1);
    for (const [id, item] of entries) {
      if (byName.get(item.label) === 1) continue;
      entries.set(id, { ...item, label: t.withCode(item.label, item.movie?.slug ?? id) });
    }
    return entries;
  }, [data]);
  // Resolve the selected IDs first. Unselected picker pages are loaded only on demand.
  const missing = needed.some(id => !items.has(id));
  useEffect(() => {
    if (missing && !error && hasNextPage && !isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [missing, error, hasNextPage, isFetching, fetchNextPage]);
  const pending = enabled && (isPending || (missing && hasNextPage));
  return { items, error, hasNextPage, isFetching, pending, fetchNextPage, refetch };
}

type OrderProps = {
  kind: 'members' | 'pins' | 'hero';
  ids: string[];
  change: (ids: string[]) => void;
  readOnly?: boolean;
};

function visibility(count: number) {
  if (count === 0) return t.hiddenAll;
  return count < 4 ? `${t.visible(count)} ${t.tooFew}` : t.visible(count);
}

function warning(item: Choice | undefined, visible: Map<string, Choice>, hero: boolean) {
  if (!item) return t.unverified;
  if (item.members) return visibility(item.members.filter(id => visible.get(id)?.eligible).length);
  if (item.status === 'DRAFT') return t.hiddenDraft;
  if (item.status === 'ARCHIVED') return t.hiddenArchive;
  if (item.status !== 'PUBLISHED') return t.unverified;
  const viewer = visible.get(item.id);
  if (!viewer?.eligible) return t.hiddenRelease;
  return hero && !viewer.playable ? t.noVideo : null;
}

function ChoiceSummary({ item, label, note }: { item?: Choice; label: string; note?: string | null }) {
  const movie = item?.movie;
  return <div className="flex min-w-0 flex-1 basis-56 items-center gap-3 [overflow-wrap:anywhere]">
    {movie && <AdminPoster movie={movie} />}
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 font-semibold">{movie?.title ?? label}</span>
        {item && <MovieStatusBadge status={item.status} />}
      </div>
      {movie && <span className="text-metadata text-text-muted">{t.titleCode(movie.slug)}</span>}
      {note && <p className="text-metadata text-warning">{note}</p>}
    </div>
  </div>;
}

export function EditorialOrder({ kind, ids, change, readOnly }: OrderProps) {
  const limit = { members: 200, pins: 3, hero: 5 }[kind];
  const pins = kind === 'pins';
  const options = useChoices(pins ? 'pins' : 'titles', ids);
  const published = ids.flatMap(id => {
    const item = options.items.get(id);
    return item?.status === 'PUBLISHED' ? item.members ?? [id] : [];
  });
  const viewer = useChoices('visible', published);
  const pending = options.pending || viewer.pending;
  const failed = options.error || viewer.error;
  const incomplete = ids.some(id => !options.items.has(id));
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState('');
  const selection = options.items.get(selected);
  const picker = useRef<HTMLSelectElement>(null);
  const refocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    refocus.current?.focus();
    refocus.current = null;
  }, [ids]);

  if ([options.error, viewer.error].some(error => error instanceof ApiRequestError && error.status === 403)) {
    return <Navigate replace to="/forbidden" />;
  }

  const add = () => {
    const item = options.items.get(selected);
    if (!item || ids.includes(selected) || ids.length >= limit) return;
    change([...ids, selected]);
    setSelected('');
    setMessage(t.added(item.label, ids.length + 1));
    refocus.current = picker.current;
  };
  const remove = (id: string, label: string) => {
    change(ids.filter(value => value !== id));
    setMessage(t.removed(label));
    refocus.current = picker.current;
  };

  return <section className="grid min-w-0 gap-3 rounded-panel border border-line bg-surface p-4"
    aria-labelledby={`${kind}-heading`}>
    <h2 className="text-lg font-semibold" id={`${kind}-heading`}>{t[kind]} · {ids.length}/{limit}</h2>
    {kind !== 'members' && <p className="text-metadata text-text-muted">{pins ? t.threshold : t.heroHelp}</p>}
    {!readOnly && <>
      <div className="grid gap-1">
        <label className="text-metadata font-semibold" htmlFor={kind}>{pins ? t.chooseCollection : t.chooseTitle}</label>
        {!pins && <p className="text-metadata text-text-muted" id={`${kind}-help`}>{t.pickHelp}</p>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select id={kind} className="min-w-0 flex-1 basis-52" ref={picker} value={selected}
          aria-describedby={pins ? undefined : `${kind}-help`} onChange={event => setSelected(event.target.value)}>
          <option value="">{t.choiceHelp}</option>
          {[...options.items.values()].filter(item => !ids.includes(item.id)).map(item =>
            <option key={item.id} value={item.id}>
              {item.movie ? t.withCode(item.movie.title, item.movie.slug) : item.label}
            </option>)}
        </Select>
        <Button variant="secondary" onClick={add} disabled={!selection || ids.length >= limit}>{t.add}</Button>
        {options.hasNextPage && <Button variant="ghost" disabled={options.isFetching}
          onClick={() => void options.fetchNextPage()}>{t.loadMore}</Button>}
      </div>
      {selection?.movie && <div className="min-w-0 rounded-control bg-raised p-3">
        <ChoiceSummary item={selection} label={selection.label} />
      </div>}
    </>}
    <div className="sr-only" role="status">{message}</div>
    {failed ? <ErrorState error={failed} title={strings.admin.loadError}
      isRetrying={options.isFetching || viewer.isFetching}
      onRetry={() => void (options.error ? options : viewer).refetch()} />
      : pending ? <p role="status">{strings.admin.loading}</p>
        : kind === 'members' && <p className="text-metadata text-text-muted">
          {incomplete ? t.unverified : visibility(published.filter(id => viewer.items.get(id)?.eligible).length)}
        </p>}
    {ids.length === 0 ? <p className="text-text-muted">
      {pins ? t.noPins : kind === 'hero' ? t.noHero : t.noMembers}
    </p> :
      <ol className="grid min-w-0 divide-y divide-line" role="list">
        {ids.map((id, index) => {
          const item = options.items.get(id);
          const label = item?.label ?? id;
          const note = failed || pending ? null : warning(item, viewer.items, kind === 'hero');
          return <li key={id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3">
            <ChoiceSummary item={item} label={label} note={note} />
            {readOnly ? <span className="text-metadata text-text-muted">{order.position(index + 1, ids.length)}</span>
              : <div className="flex min-w-0 flex-wrap items-end gap-2">
                <OrderControls index={index} count={ids.length} label={label} save="manual" retainDirection
                  onMove={offset => {
                    const next = movedOrder(ids, id, offset);
                    if (!next) return;
                    change(next);
                    setMessage(t.moved(label, index + offset + 1, next.length));
                  }} />
                <Button size="compact" className="min-h-9" variant="ghost"
                  aria-label={t.action(t.remove, label, index + 1)} onClick={() => remove(id, label)}>
                  {t.remove}
                </Button>
              </div>}
          </li>;
        })}
      </ol>}
  </section>;
}
