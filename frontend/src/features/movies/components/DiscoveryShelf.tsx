import { TitleRail } from '../../../components/TitleRail';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { vietnameseStrings } from '../../../strings/vi';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { decodeShelf, visibleShelf, type Shelf } from '../discovery';
import { HomeCard } from './HomeCard';
import { HomeVisibility } from '../homeVisibility';
import { PosterArt } from './PosterArt';

const copy = vietnameseStrings.discovery;

type ShelfProps = { titleId?: string; defer?: boolean; onReady?: (ready: boolean) => void };

export function DiscoveryShelf({ titleId, ...rest }: ShelfProps) {
  const { user, generation } = useAuth();
  if (!user) return null;
  return <Row key={`${user.id}:${generation}:${titleId}`} titleId={titleId} {...rest} />;
}

type State = { data: Shelf } | { error: unknown } | null;

// ADR-015 D13: keep results only in this mounted row, outside the query cache.
function Row({ titleId, defer, onReady }: ShelfProps) {
  const client = useApiClient();
  const { withdrawn } = useContext(HomeVisibility);
  const region = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<State>(null);

  useEffect(() => {
    function display(data: Shelf) {
      const row = region.current;
      if (!data.cards.length && row && document.activeElement === row) row.closest('main')?.focus();
      setResult({ data });
    }
    const controller = new AbortController();
    const { signal } = controller;
    const path = titleId ? `/titles/${titleId}/similar` : '/me/recommendations';
    client.request(path, {
      authenticated: true, cache: 'no-store',
      signal: titleId ? signal : AbortSignal.any([signal, AbortSignal.timeout(8000)])
    })
      .then(value => {
        if (!signal.aborted) display(decodeShelf(value, !titleId, withdrawn));
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof AuthenticationSupersededError
          || (titleId && error instanceof ApiRequestError && error.status === 404)) {
          display({ cards: [] });
        } else setResult({ error });
      });
    return () => controller.abort();
  }, [attempt, client, titleId, withdrawn]);

  useEffect(() => {
    if (result) onReady?.(true);
  }, [result, onReady]);

  function retry() {
    region.current?.focus({ preventScroll: true });
    setResult(null);
    setAttempt(value => value + 1);
  }

  if (defer) return null;
  // Withdraw denied titles immediately while keeping other links and focus during the refresh.
  const state = result && 'data' in result ? { data: visibleShelf(result.data, withdrawn) } : result;
  if (state && 'data' in state && !state.data.cards.length) return null;
  return <div ref={region} tabIndex={-1} className="min-w-0 [overflow-wrap:anywhere]">
    {!state ? <LoadingState label={titleId ? copy.loadingSimilar : copy.loadingPersonal}>
      <div className="flex gap-4 overflow-hidden p-2">
        {[1, 2, 3, 4, 5, 6].map(i => <div key={i}
          className="aspect-[2/3] w-44 shrink-0 rounded-lg bg-surface lg:w-52" />)}
      </div>
    </LoadingState>
      : 'error' in state ? <ErrorState title={titleId ? copy.similarFailed : copy.personalFailed}
        error={state.error} onRetry={retry} />
        : <Cards shelf={state.data} />}
  </div>;
}

function Cards({ shelf: { cards, seed } }: { shelf: Shelf }) {
  const label = seed ? copy[seed.reason](seed.displayTitle) : copy.similar;
  return <TitleRail label={label}>
    {cards.map(({ movie, next, genres, people }) => {
      const id = `discovery-reason-${movie.id}`;
      const reason = <p id={id} className="mt-1 text-sm leading-5 text-text-muted">
        {next ? <span className="mt-1 inline-block rounded-control bg-accent px-2 py-1 text-xs font-bold text-on-accent">
          {copy.next}
        </span> : copy.overlap(genres, people)}
      </p>;
      if (seed) return <HomeCard key={movie.id} movie={movie} reason={id}>{reason}</HomeCard>;
      return <li key={movie.id} className="min-w-0 snap-start">
        <Link to={`/titles/${movie.id}`} aria-describedby={id}
          className="grid grid-cols-1 gap-3 rounded-lg font-semibold
          hover:text-accent focus-visible:ring-2 focus-visible:ring-accent">
          <PosterArt movie={movie} className="rounded-lg" />
          <span>
            {movie.title}
            {movie.partLabel && movie.partLabel !== movie.title && (
              <span className="block text-sm font-normal text-text-muted">{movie.partLabel}</span>
            )}
          </span>
        </Link>
        {reason}
      </li>;
    })}
  </TitleRail>;
}
