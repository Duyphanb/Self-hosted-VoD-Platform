import { CustomLists } from './CustomLists';
import { More } from './More';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { EmptyState, ErrorState } from '../../components/StateViews';
import { Pagination } from '../../components/Pagination';
import { LibraryLoading } from './LibraryLoading';
import './library.css';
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
  const active = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const link = active.current;
    const nav = link?.parentElement;
    if (!link || !nav) return;
    const reveal = () => {
      const bounds = nav.getBoundingClientRect();
      const item = link.getBoundingClientRect();
      if (item.left < bounds.left) nav.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) nav.scrollLeft += item.right - bounds.right;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(link);
    return () => observer.disconnect();
  }, [current]);
  return <div className="viewer-library grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]" data-section={current}
    onKeyDownCapture={event => {
      keyboardSelect.current = event.target instanceof HTMLSelectElement && event.key !== 'Enter';
    }}
    onPointerDownCapture={() => {
      keyboardSelect.current = false;
    }}>
    <h1 tabIndex={-1} className="text-3xl font-semibold">{t.title}</h1>
    <nav aria-label={t.title} className="library-tabs">
      {Object.entries(t.tabs).map(([key, label]) => (
        <Link key={key} data-library-tab={key} aria-current={current === key ? 'page' : undefined}
          ref={current === key ? active : undefined}
          to={key === 'library' ? '/library' : '?tab=' + key}>{label}</Link>
      ))}
    </nav>
    <h2 ref={heading} tabIndex={-1}
      className={current === 'lists' && !params.get('list') ? 'mt-3 text-2xl font-semibold' : 'sr-only'}>
      {t.tabs[current]}
    </h2>
    <TabFeedback key={current}>
      {current === 'lists' ? <CustomLists />
        : current === 'resume' ? <>
          <p className="text-sm text-text-muted">{strings.viewer.resumeHint}{' '}
            <Link className="text-accent underline" to="/library?status=WATCHING">{strings.viewer.trackedWatching}</Link>
          </p>
          <Resume />
        </>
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
  if (!query.data) return <LibraryLoading layout="resume" />;
  if (!query.data.length) return <EmptyState title={t.noResume} />;
  return <div className="library-resume">
    {query.data.map(item => <article key={item.movie.id} className="relative min-w-0">
      <ContinueWatchingCard item={item} home />
      <More label={[item.movie.title, item.movie.partLabel, item.movie.releaseYear].filter(Boolean).join(' · ')}>
        <Link className="viewer-card px-2 py-3" to={'/titles/' + item.movie.id}>{strings.viewer.detail}</Link>
        <Action label={t.hide} change={{ feedback: t.hidden,
          path: `/me/continue-watching/${item.movie.id}/hidden`, method: 'PUT' }} />
        {item.progress && <ResetProgress id={item.movie.id} title={item.movie.title} />}
      </More>
    </article>)}
  </div>;
}

function Paged({ section }: { section: Section }) {
  const apiClient = useApiClient();
  const navigate = useNavigate();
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
    {section === 'library' && <p className="library-hint text-text-muted">
      <span aria-hidden="true">ⓘ</span> {strings.viewer.trackingHint}{' '}
      <Link className="font-semibold text-accent-hover hover:underline" to="?tab=resume">{strings.viewer.resumeLink} →</Link>
    </p>}
    {section === 'library' && <div className="flex flex-wrap items-center gap-1.5" data-library-filters role="group" aria-label={t.filter}>
      {[...views, ...LIBRARY_STATUSES].map(key => {
        const selected = key === (status ?? view);
        const item = LIBRARY_STATUSES.find(s => s === key);
        return <Button key={key} variant="secondary" size="compact" aria-pressed={selected}
          data-filter={key}
          onClick={() => setParams(item ? { status: item, sort } : { view: key, sort })}>
          {selected && <span className="mr-1" aria-hidden="true">✓</span>}
          {item ? <StatusLabel status={item} /> : key === 'ALL' ? t.all : key === 'TRACKED' ? t.tracked : t.unset}
        </Button>;
      })}
    </div>}
    <div className="library-toolbar flex flex-wrap items-center justify-between gap-3 text-sm text-text-muted">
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
      : !data ? <LibraryLoading layout="rows" />
        : !data.rows.length ? <EmptyState title={section === 'library' && (status || view !== 'ALL')
          ? t.filteredEmpty : empty[section]} />
          : <div className={section === 'library' ? 'library-results' : undefined}>
            {section !== 'history' && <div aria-hidden="true" className={'library-row library-head ' + section}>
              <span>{t.film}</span>
              {section === 'library' && <><span>{t.status}</span><span>{t.progress}</span></>}
              <span>{t.score}</span><span>{section === 'ratings' ? t.ratedAt : t.activity}</span>
            </div>}
            {labelRows(data.rows).map(({ row, titleLabel, subtitle }, i) => {
              const prev = data.rows[i - 1];
              const day = row.section === 'history' ? t.day(row.date) : null;
              return <div key={row.section === 'history' ? row.episode.id : section + row.title.id}>
                {day && (prev?.section !== 'history' || day !== t.day(prev.date))
                  && <h2 className="mt-4 text-sm font-semibold text-text-muted">{day}</h2>}
                <Row row={row} pagePath={path} titleLabel={titleLabel} subtitle={subtitle} />
              </div>;
            })}
          </div>}
    {data && !query.isError && <Pagination numberedOnMobile page={page + 1}
      totalPages={Math.min(10001, data.totalPages)} onPageChange={value => void navigate(at(value - 1))} />}
  </>;
}

type LibraryRow = ReturnType<typeof decodePage>['rows'][number];

function labelRows(rows: LibraryRow[]) {
  const labels = rows.map(row => {
    const { contentType, releaseYear, partLabel } = row.title;
    const type = contentType === 'UNKNOWN' ? strings.common.unknown : strings.contentTypes[contentType];
    const details = [type, releaseYear, partLabel].filter(Boolean).join(' · ');
    const episode = row.section === 'history' && contentType !== 'MOVIE' ? row.episode : null;
    const subtitle = episode ? [
      details,
      episode.displayLabel === String(episode.ordinal) ? null : `${strings.bulk.order} ${episode.ordinal}`,
      t.episode(episode.displayLabel), episode.name
    ].filter(Boolean).join(' · ') : details;
    return { row, details, subtitle };
  });

  // A year and a free-form label can read identically. A new suffix can also match
  // another label. Each repeat marks at least one more title on this page (at most 20).
  const ambiguous = new Set<string>();
  let previousSize: number;
  let result;
  do {
    previousSize = ambiguous.size;
    const seen = new Map<string, string>();
    result = labels.map(({ row, details, subtitle }) => {
      const { id, title, slug } = row.title;
      const suffix = ambiguous.has(id) ? ' · ' + slug : '';
      for (const text of [details, subtitle]) {
        const key = (title + ' ' + text + suffix).normalize().toLowerCase().replace(/[\s·]+/g, ' ').trim();
        const previous = seen.get(key);
        if (previous && previous !== id) {
          ambiguous.add(previous);
          ambiguous.add(id);
        }
        seen.set(key, id);
      }
      return { row, titleLabel: title + ' · ' + details + suffix, subtitle: subtitle + suffix };
    });
  } while (ambiguous.size !== previousSize);
  return result;
}

function Row({ row, pagePath, titleLabel, subtitle }: {
  row: LibraryRow; pagePath: string; titleLabel: string; subtitle: string
}) {
  const { id, title } = row.title;
  const movie = row.title.contentType === 'MOVIE';
  return <article className={'library-row ' + row.section}>
    <Link className="group flex min-w-0 items-center gap-3" to={'/titles/' + id}>
      {row.section !== 'history' && <div className="library-poster shrink-0">
        <PosterArt movie={row.title} showTitle={false} className="rounded-control [&>span]:hidden" />
      </div>}
      <div className="min-w-0">
        <span className="font-semibold group-hover:text-accent-hover">{title}</span>
        <p className="text-sm text-text-muted">{subtitle}</p>
      </div>
    </Link>
    {row.section === 'history' ? <>
      <span className={row.completed ? 'text-success' : 'text-text-muted'}>
        {row.completed ? strings.catalog.completed : t.incomplete}
      </span>
      <time dateTime={row.date}>{strings.common.formatDateTime(row.date)}</time>
      <More label={title + ' · ' + subtitle}>
        <Mark episode={row.episode} completed={row.completed} />
        {!movie && <Action label={t.clearEpisode}
          description={[title, subtitle, t.clearInfo, t.retained].join(' · ')}
          change={{ path: '/me/history/episodes/' + row.episode.id, method: 'DELETE', feedback: t.episodeRemoved }} />}
        <Action label={t.clearTitle} description={[titleLabel, t.titleInfo, t.retained].join(' · ')}
          change={{ path: '/me/history/titles/' + id, method: 'DELETE', feedback: t.titleRemoved }} />
      </More>
    </> : <>
      {row.section === 'library' && <>
        <Tracking id={id} status={row.status} pagePath={pagePath} />
        {movie ? <span className={row.watched ? 'library-finished' : 'text-text-muted'}>
          {row.watched > 0 && <span aria-hidden="true">✓ </span>}
          {row.watched ? strings.catalog.completed : row.total ? t.incomplete : strings.common.unspecified}
        </span> : <div className="library-completion grid gap-1.5">
          <span>{t.episodes(row.watched, row.total)}</span>
          {row.total > 0 && <progress className="library-progress w-full accent-accent"
            aria-label={t.episodes(row.watched, row.total)}
            value={row.watched} max={row.total} />}
          {row.total > 0 && row.total === row.watched && <span className="text-xs text-success">{t.available}</span>}
        </div>}
      </>}
      <Rating compact title={titleLabel} id={id} score={row.score} />
      <time dateTime={row.date}>
        <span className="sr-only">{row.section === 'ratings' ? t.ratedAt : t.activity} </span>
        {row.section === 'library' ? <>{strings.common.formatDateTime(row.date, 'date')}{' '}
          <small>{strings.common.formatDateTime(row.date, 'time')}</small>
        </> : strings.common.formatDateTime(row.date)}
      </time>
      {row.section === 'library' && row.watched > 0 && <More label={titleLabel}>
        <ResetProgress id={id} title={titleLabel} />
      </More>}
    </>}
  </article>;
}

function Stats() {
  const apiClient = useApiClient();
  const query = useQuery({
    queryKey: [...libraryKey, 'stats'],
    queryFn: async ({ signal }) => decodeStats(await apiClient.request('/me/stats', { authenticated: true, signal }))
  });
  if (query.isError) return <ErrorState title={t.failed} error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data;
  if (!data) return <LibraryLoading layout="stats" />;
  if (!data.ratedTitleCount && !data.completedEpisodeCount && !data.allAvailableWatchedTitleCount
    && data.statuses.every(s => !s.n)) return <EmptyState title={t.noStats} />;
  const genreMax = Math.max(1, ...data.genres.map(g => g.total));
  const peak = Math.max(1, ...data.ranges.map(r => r.n));
  return <>
    <section>
      <h3 className="mb-2 text-xl font-bold">{t.status}</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 min-[900px]:grid-cols-6">
        {data.statuses.map(({ status, n }) => <Link key={status} className="library-tile viewer-card"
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
        <Link className="viewer-card" to="?tab=ratings"><strong>{data.ratedTitleCount}</strong>{t.rated}</Link>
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
