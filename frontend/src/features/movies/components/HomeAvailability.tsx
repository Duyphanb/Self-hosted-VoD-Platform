import { useQuery } from '@tanstack/react-query';
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState } from '../../../components/StateViews';
import { TitleRail } from '../../../components/TitleRail';
import { AuthenticationSupersededError } from '../../../lib/api/client';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { decodeAvailability, type AvailabilityTab } from '../homeAvailability';
import { editorial } from '../../../strings/editorial';
import { homeMetadata, homeTitle } from '../homeMetadata';
import { HomeVisibility } from '../homeVisibility';
import type { MovieSummary } from '../moviesApi';
import './updates.css';
import { PosterArt } from './PosterArt';

const tabs = ['added', 'episodes'] as const;
const copy = strings.homeAvailability;

type AvailabilityProps = { onReady?: (ready: boolean) => void };

export function HomeAvailability({ onReady }: AvailabilityProps) {
  const { user, generation } = useAuth();
  if (!user) return null;
  const session = `${user.id}:${generation}`;
  return <Tabs key={session} session={session} onReady={onReady} />;
}

function Tabs({ session, onReady }: { session: string } & AvailabilityProps) {
  const [tab, select] = useState<AvailabilityTab>('added');
  const id = useId();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const controls = useRef<HTMLDivElement>(null);

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const arrows = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (!arrows && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const other = tab === 'added' ? 'episodes' : 'added';
    const next = arrows ? other : event.key === 'Home' ? 'added' : 'episodes';
    select(next);
    controls.current?.querySelectorAll('button')[tabs.indexOf(next)].focus();
  }

  return <section aria-labelledby={id} className="home-updates grid min-w-0 grid-cols-1 gap-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="text-2xl font-semibold">{copy.heading}</h2>
      <Link className="text-accent hover:underline" to="/titles">{copy.explore} →</Link>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div ref={controls} role="tablist" aria-label={copy.tabs} className="flex min-w-0 flex-wrap gap-1">
        {tabs.map(key => <button key={key} role="tab" type="button" id={id + key}
          aria-controls={id + '-panel-' + key} aria-selected={key === tab} tabIndex={key === tab ? 0 : -1}
          className="relative min-h-11 rounded-control px-3 py-2 text-sm font-semibold text-text-muted
            aria-selected:bg-selected-bg aria-selected:text-text hover:text-text"
          onClick={() => select(key)} onKeyDown={navigate}>
          {copy[key].label}
          {key === tab && <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-control
            border-2 border-accent forced-colors:border-[Highlight]" />}
        </button>)}
      </div>
      <div ref={setHost} className="ml-auto empty:hidden" />
    </div>
    {tabs.map(key => key === tab
      ? <Panel key={key} tab={key} session={session} id={id} host={host} onReady={onReady} />
      : <div key={key} role="tabpanel" id={id + '-panel-' + key} aria-labelledby={id + key} hidden />)}
  </section>;
}

interface PanelProps extends AvailabilityProps {
  tab: AvailabilityTab;
  session: string;
  id: string;
  host: HTMLElement | null;
}

function Panel({ tab, session, id, host, onReady }: PanelProps) {
  const client = useApiClient();
  const panel = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const { withdrawn } = useContext(HomeVisibility);
  const { data: result, error, refetch, isFetching } = useQuery({
    queryKey: ['home-availability', session, tab],
    queryFn: async ({ signal }) => decodeAvailability(await client.request(`/home/availability?tab=${tab}`,
      { authenticated: true, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }), tab),
    gcTime: 0,
    networkMode: 'offlineFirst',
    retry: false,
    refetchOnMount: 'always'
  });
  const data = result?.filter(item => !withdrawn.has(item.movie.id));
  useEffect(() => {
    onReady?.(!!result || !!error);
  }, [onReady, result, error]);
  // Keep focused cards mounted during a background refresh. If a link or retry button vanishes,
  // restore focus locally before the shell falls back to the page heading.
  useLayoutEffect(() => {
    if (lastFocused.current && !lastFocused.current.isConnected && document.activeElement === document.body) {
      panel.current?.focus();
    }
  });

  function retry() {
    panel.current?.focus({ preventScroll: true });
    void refetch();
  }

  const text = copy[tab];
  return <div role="tabpanel" ref={panel} id={id + '-panel-' + tab} aria-labelledby={id + tab}
    tabIndex={0} className="min-w-0" aria-busy={isFetching}
    onFocusCapture={event => {
      lastFocused.current = event.target;
    }}
    onBlurCapture={event => {
      const target = event.target;
      queueMicrotask(() => {
        if (target.isConnected && lastFocused.current === target && document.activeElement !== target) {
          lastFocused.current = null;
        }
      });
    }}>
    {error && !(error instanceof AuthenticationSupersededError)
      ? <ErrorState title={text.failed} error={error} onRetry={retry} isRetrying={isFetching} />
      : !data || error ? <LoadingState label={text.loading} />
        : !data.length ? <EmptyState title={text.empty} description={copy.hint}>
          <Link className="text-accent hover:underline" to="/titles">{strings.viewer.browse}</Link>
        </EmptyState>
          : <Cards data={data} label={text.label} host={host} />}
  </div>;
}

function UpdateTitle({ movie }: { movie: MovieSummary }) {
  const metadataId = useId();
  const details = homeMetadata(movie, false);
  const part = movie.partLabel !== movie.title && movie.partLabel;
  return <Link to={`/titles/${movie.id}`} aria-label={homeTitle(movie)}
    aria-describedby={details ? metadataId : undefined}>
    <PosterArt movie={movie} showTitle={false} className="update-art" />
    <span className="min-w-0">
      <strong className="line-clamp-2 text-sm" title={movie.title}>{movie.title}</strong>
      <span className="line-clamp-2 text-sm text-text-muted">
        {part}{part && details && ' · '}<span id={metadataId}>{details}</span>
      </span>
    </span>
  </Link>;
}

function Cards({ data, label, host }: {
  data: ReturnType<typeof decodeAvailability>;
  label: string;
  host: HTMLElement | null;
}) {
  const [expanded, expand] = useState(false);
  const chip = 'max-w-full rounded-control px-2 py-2 text-sm font-semibold text-accent hover:underline';
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The disclosure follows the list. Resume keyboard navigation at the first new title.
    if (expanded) list.current?.querySelector<HTMLAnchorElement>('li:nth-child(7) > a')?.focus();
  }, [expanded]);
  const more = data.length > 6;
  return <div ref={list} data-expanded={expanded && more} id={listId}>
    <TitleRail label={label} controlsHost={host}>
      {data.map(({ movie, episodes, remaining }) => <li key={movie.id} className="min-w-0 snap-start">
        <UpdateTitle movie={movie} />
        {!!episodes.length && <div className="flex flex-wrap">
          {episodes.map(({ episodeId, displayLabel }) => <Link key={episodeId} className={chip}
            to={`/watch/${episodeId}`} aria-label={copy.watch(movie.title, displayLabel)}>
            {strings.library.episode(displayLabel)}
          </Link>)}
          {remaining > 0 && <Link className={chip} to={`/titles/${movie.id}#danh-sach-tap`}
            aria-label={copy.list(movie.title, remaining)}>{copy.more(remaining)}</Link>}
        </div>}
      </li>)}
    </TitleRail>
    {more && <button type="button" className="mx-auto block min-h-11 px-3 text-sm font-semibold text-accent"
      aria-controls={listId} aria-expanded={expanded} onClick={() => expand(value => !value)}>
      {expanded ? editorial.collapse : editorial.allUpdates(data.length)}
    </button>}
  </div>;
}
