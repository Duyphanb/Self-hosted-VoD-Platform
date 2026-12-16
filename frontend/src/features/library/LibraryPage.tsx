import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../components/Button';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { PosterArt } from '../movies/components/PosterArt';
import { LIBRARY_STATUSES } from '../movies/moviesApi';
import { ContinueWatchingCard } from '../progress/components/ContinueWatchingCard';
import { useContinueWatching } from '../progress/continueWatchingQueries';
import { Action, Mark, Rating, ResetProgress, StatusLabel, Tracking } from './Controls';
import { decodePage, decodeStats, LibraryFeedback, libraryKey, type Section } from './libraryApi';

const t = strings.library;
const views = ['ALL', 'TRACKED', 'UNTRACKED'];
const empty = { library: t.empty, history: t.noHistory, ratings: t.noRatings };

export function LibraryPage() {
  const [params] = useSearchParams();
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(params);
  const keyboardSelect = useRef(false);
  useEffect(() => {
    // Native selects can fire change on each arrow key before the user finishes choosing.
    const filterFocused = document.activeElement?.closest('[data-library-filters]');
    if (previous.current !== params && !keyboardSelect.current && !filterFocused) heading.current?.focus();
    keyboardSelect.current = false;
    previous.current = params;
  }, [params]);
  const tab = params.get('tab');
  const current = tab && Object.keys(t.tabs).includes(tab) ? tab as keyof typeof t.tabs : 'library';
  return <div className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]"
    onKeyDownCapture={event => {
      keyboardSelect.current = event.target instanceof HTMLSelectElement && event.key !== 'Enter';
    }}
    onPointerDownCapture={() => {
      keyboardSelect.current = false;
    }}>
    <h1 tabIndex={-1} className="text-3xl font-semibold">{t.title}</h1>
    <nav aria-label={t.title} className="flex flex-wrap gap-2 border-b border-line pb-3">
      {Object.entries(t.tabs).map(([key, label]) => (
        <Link key={key} data-library-tab={key} aria-current={current === key ? 'page' : undefined}
          className="yuume-nav-link rounded-control px-3 py-2 font-semibold aria-[current=page]:bg-selected-bg"
          to={key === 'library' ? '/library' : '?tab=' + key}>{label}</Link>
      ))}
    </nav>
    <h2 ref={heading} tabIndex={-1} className="sr-only">{t.tabs[current]}</h2>
    <TabFeedback key={current}>
      {current === 'lists' ? <EmptyState title={t.listsPending} />
        : current === 'resume' ? <Resume />
          : current === 'stats' ? <Stats /> : <Paged section={current} />}
    </TabFeedback>
  </div>;
}

function TabFeedback({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState('');
  return <LibraryFeedback.Provider value={setMessage}>
    <div role="status" className={message ? 'text-sm' : 'sr-only'}>{message}</div>
    {children}
  </LibraryFeedback.Provider>;
}

function Resume() {
  const query = useContinueWatching();
  if (query.isError) return <ErrorState title={t.failed} error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <LoadingState label={t.loading} />;
  if (!query.data.length) return <EmptyState title={t.noResume} />;
  return <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 lg:grid-cols-5">
    {query.data.map(item => <div key={item.movie.id} className="grid content-start gap-2">
      <ContinueWatchingCard item={item} />
      <Action label={t.hide} change={{ feedback: t.hidden,
        path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
      {item.progress && <ResetProgress id={item.movie.id} title={item.movie.title} />}
    </div>)}
  </div>;
}

function Paged({ section }: { section: Section }) {
  const apiClient = useApiClient();
  const [params, setParams] = useSearchParams();
  const requested = Number(params.get('page'));
  const page = Number.isInteger(requested) && requested >= 0 && requested <= 10000 ? requested : 0;
  const options = new URLSearchParams({ page: String(page), size: '20' });
  const status = LIBRARY_STATUSES.find(s => s === params.get('status'));
  const view = views.find(key => key === params.get('view')) ?? 'ALL';
  if (section === 'library') {
    if (status) options.set('status', status);
    else options.set('view', view);
  }
  const sorts = section === 'library' ? { recent: t.recent, title: t.byTitle, rating_desc: t.high }
    : { recent: t.recent, rating_desc: t.high, rating_asc: t.low };
  const sort = Object.keys(sorts).find(key => key === params.get('sort')) ?? 'recent';
  if (section !== 'history') options.set('sort', sort);
  const path = '/me/' + section + '?' + options;
  const query = useQuery({
    queryKey: [...libraryKey, section, path, page],
    queryFn: async ({ signal }) => decodePage(
      await apiClient.request(path, { authenticated: true, signal }), section, page)
  });
  const data = query.data;
  const at = (n: number) => '?' + new URLSearchParams({
    tab: section, ...Object.fromEntries(options), page: String(n)
  });
  if (data && !query.isFetching && !query.isError && page > 0 && page >= data.totalPages) {
    return <Navigate replace to={at(Math.max(0, data.totalPages - 1))} />;
  }
  return <>
    {section === 'library' && <div className="flex flex-wrap items-center gap-1.5" data-library-filters role="group" aria-label={t.filter}>
      {[...views, ...LIBRARY_STATUSES].map(key => {
        const selected = key === (status ?? view);
        const item = LIBRARY_STATUSES.find(s => s === key);
        return <Button key={key} variant="secondary" size="compact" aria-pressed={selected}
          className="!rounded-full !px-3 aria-pressed:!border-accent aria-pressed:!bg-selected-bg"
          onClick={() => setParams(item ? { status: item, sort } : { view: key, sort })}>
          {selected && <span className="mr-1" aria-hidden="true">✓</span>}
          {item ? <StatusLabel status={item} /> : key === 'ALL' ? t.all : key === 'TRACKED' ? t.tracked : t.unset}
        </Button>;
      })}
    </div>}
    <div className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
      {section === 'history' ? <p className="mr-auto">{t.historyHint}</p>
        : data && !query.isError && <span>{t.countFilms(data.totalElements)}</span>}
      {section !== 'history' && <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{t.sort}
        <select className="library-select" value={sort} onChange={event => {
          const next = new URLSearchParams(params);
          next.delete('page');
          next.set('sort', event.target.value);
          setParams(next);
        }}>
          {Object.entries(sorts).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
        </select>
      </label>}
      {section === 'history' && data && !query.isError && <Action destructive label={t.clear}
        description={t.allInfo + ' ' + t.retained} change={{ path: '/me/history?scope=ALL',
          method: 'DELETE', feedback: t.historyRemoved }} />}
    </div>
    {query.isError ? <ErrorState title={t.failed} error={query.error} onRetry={() => void query.refetch()} />
      : !data ? <LoadingState label={t.loading} />
        : !data.rows.length ? <EmptyState title={empty[section]} />
          : <div>
            {section !== 'history' && <div aria-hidden="true" className={'library-row library-head ' + section}>
              <span>{t.film}</span>
              {section === 'library' && <><span>{t.status}</span><span>{t.progress}</span></>}
              <span>{t.score}</span><span>{section === 'ratings' ? t.ratedAt : t.activity}</span>
            </div>}
            {data.rows.map((row, i) => {
              const prev = data.rows[i - 1];
              const day = row.section === 'history' ? t.day(row.date) : null;
              return <div key={row.section === 'history' ? row.episode.id : section + row.title.id}>
                {day && (prev?.section !== 'history' || day !== t.day(prev.date))
                  && <h2 className="mt-4 text-sm font-semibold text-text-muted">{day}</h2>}
                <Row row={row} pagePath={path} />
              </div>;
            })}
          </div>}
    {data && !query.isError && data.totalPages > 1 && <div className="flex flex-wrap items-center gap-3">
      {page > 0 && <LinkButton variant="secondary" to={at(page - 1)}>{t.previous}</LinkButton>}
      <span>{strings.common.pageOf(page + 1, data.totalPages)}</span>
      {page < Math.min(10000, data.totalPages - 1) && <LinkButton to={at(page + 1)}>{t.next}</LinkButton>}
    </div>}
  </>;
}

function Row({ row, pagePath }: { row: ReturnType<typeof decodePage>['rows'][number]; pagePath: string }) {
  const { id, title } = row.title;
  const movie = row.title.contentType === 'MOVIE';
  const type = row.title.contentType === 'UNKNOWN' ? strings.common.unknown : strings.contentTypes[row.title.contentType];
  const subtitle = row.section === 'history'
    ? movie ? type : [t.episode(row.episode.displayLabel), row.episode.name].filter(Boolean).join(' · ')
    : [type, row.title.releaseYear].filter(Boolean).join(' · ');
  return <article aria-label={title} className={'library-row ' + row.section}>
    <Link className="group flex min-w-0 items-center gap-3" aria-label={title} to={'/titles/' + id}>
      {row.section !== 'history' && <div className="w-12 shrink-0">
        <PosterArt movie={row.title} showTitle={false} className="rounded-control [&>span]:hidden" />
      </div>}
      <div className="min-w-0">
        <span className="font-semibold group-hover:underline">{title}</span>
        <p className="text-sm text-text-muted">{subtitle}</p>
      </div>
    </Link>
    {row.section === 'history' ? <>
      <span className={row.completed ? 'text-success' : 'text-text-muted'}>
        {row.completed ? strings.catalog.completed : t.incomplete}
      </span>
      <time dateTime={row.date}>{strings.common.formatDateTime(row.date)}</time>
      <More label={movie ? title : title + ' · ' + subtitle}>
        <Mark episode={row.episode} completed={row.completed} />
        {!movie && <Action label={t.clearEpisode}
          description={[title, t.episode(row.episode.displayLabel), t.clearInfo, t.retained].join(' · ')}
          change={{ path: '/me/history/episodes/' + row.episode.id, method: 'DELETE', feedback: t.episodeRemoved }} />}
        <Action label={t.clearTitle} description={[title, t.titleInfo, t.retained].join(' · ')}
          change={{ path: '/me/history/titles/' + id, method: 'DELETE', feedback: t.titleRemoved }} />
      </More>
    </> : <>
      {row.section === 'library' && <>
        <Tracking id={id} status={row.status} pagePath={pagePath} />
        {movie ? <span className={row.watched ? 'text-success' : 'text-text-muted'}>
          {row.watched ? strings.catalog.completed : row.total ? t.incomplete : strings.common.unspecified}
        </span> : <div className="grid gap-1">
          <span>{t.episodes(row.watched, row.total)}</span>
          {row.total > 0 && <progress className="library-progress h-2 w-full accent-accent" aria-label={t.episodes(row.watched, row.total)}
            value={row.watched} max={row.total} />}
          {row.total > 0 && row.total === row.watched && <span className="text-xs text-success">{t.available}</span>}
        </div>}
      </>}
      <Rating compact title={title} id={id} score={row.score} />
      <time dateTime={row.date}>
        <span className="sr-only">{row.section === 'ratings' ? t.ratedAt : t.activity} </span>
        {strings.common.formatDateTime(row.date)}
      </time>
      {row.section === 'library' && row.watched > 0 && <More label={title}><ResetProgress id={id} title={title} /></More>}
    </>}
  </article>;
}

function More({ children, label }: { children: ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      const root = container.current;
      if (root && event.target instanceof Node && !root.contains(event.target)
        && !root.querySelector('[role=dialog]')) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);
  return <div ref={container} className="library-more relative justify-self-end" onKeyDown={event => {
    if (event.key === 'Escape' && !container.current?.querySelector('[role=dialog]')) {
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <Button ref={trigger} variant="ghost" size="compact" aria-label={t.more + ' · ' + label} aria-expanded={open}
      onClick={() => setOpen(!open)}>•••</Button>
    {open && <div className="library-actions">
      {children}
    </div>}
  </div>;
}

function Stats() {
  const apiClient = useApiClient();
  const query = useQuery({
    queryKey: [...libraryKey, 'stats'],
    queryFn: async ({ signal }) => decodeStats(await apiClient.request('/me/stats', { authenticated: true, signal }))
  });
  if (query.isError) return <ErrorState title={t.failed} error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data;
  if (!data) return <LoadingState label={t.loading} />;
  if (!data.ratedTitleCount && !data.completedEpisodeCount && !data.allAvailableWatchedTitleCount
    && data.statuses.every(s => !s.n)) return <EmptyState title={t.noStats} />;
  const genreMax = Math.max(1, ...data.genres.map(g => g.total));
  const peak = Math.max(1, ...data.ranges.map(r => r.n));
  return <>
    <section>
      <h3 className="mb-2 text-xl font-bold">{t.status}</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 min-[900px]:grid-cols-6">
        {data.statuses.map(({ status, n }) => <Link key={status} className="library-tile hover:underline"
          to={'?status=' + status}><strong>{n}</strong><span><StatusLabel status={status} /></span></Link>)}
      </div>
    </section>
    <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
      <section className="library-tile">
        <h3>{t.progress}</h3>
        <div className="grid grid-cols-2 gap-4">
          <p><strong>{data.completedEpisodeCount}</strong>{t.completed}</p>
          <p><strong>{data.allAvailableWatchedTitleCount}</strong>{t.finishedTitles}</p>
        </div>
        <p>{t.duration}<strong>{t.estimate(data.estimatedSeconds, data.unknownEpisodeCount)}</strong></p>
        <p>{t.durationHint}</p>
      </section>
      <section className="library-tile">
        <h3>{t.genres}</h3>
        {!data.genres.length ? <p>{t.noGenres}</p> : <>
          <p>{t.genreHint}</p>
          <ol className="grid gap-3 text-text">
            {data.genres.map(g => <li key={g.id} className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1fr_2fr_auto]">
              {g.name}
              <span aria-hidden="true" className="order-last col-span-full h-3 rounded-r bg-accent sm:order-none sm:col-auto"
                style={{ width: g.total / genreMax * 100 + '%' }} />
              <span>{t.countFilms(g.total)}</span>
            </li>)}
          </ol>
        </>}
      </section>
    </div>
    <section className="library-tile">
      <h3>{t.score}</h3>
      <div className="flex flex-wrap gap-8">
        <Link className="hover:underline" to="?tab=ratings"><strong>{data.ratedTitleCount}</strong>{t.rated}</Link>
        <p><strong>{data.meanRating === null ? t.unrated : t.format(data.meanRating)}</strong>{t.mean}</p>
      </div>
      <p>{t.distribution}</p>
      <p>{t.buckets}</p>
      <div aria-hidden="true" className="grid max-w-3xl grid-cols-10 gap-0.5 text-center text-xs text-text">
        {data.ranges.map(({ min, max, n }) => <div key={min} title={t.format(min) + '–' + t.format(max)}>
          <div className="flex h-44 flex-col items-center justify-end border-b border-control-boundary">
            {n > 0 && <span>{n}</span>}
            <div className="w-[70%] shrink-0 rounded-t bg-accent" style={{ height: n / peak * 75 + '%' }} />
          </div>
          {min}
        </div>)}
      </div>
      <details>
        <summary className="cursor-pointer py-2 underline">{t.table}</summary>
        <table className="w-full text-left">
          <caption className="sr-only">{t.distribution}</caption>
          <thead><tr><th scope="col">{t.range}</th><th scope="col">{t.films}</th></tr></thead>
          <tbody>{data.ranges.map(({ min, max, n }) => <tr key={min}>
            <th scope="row">{t.format(min)}{min !== max && '–' + t.format(max)}</th><td>{n}</td>
          </tr>)}</tbody>
        </table>
      </details>
    </section>
  </>;
}
