import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTitleDestination } from '../../search/resultPosition';
import { HomeHover } from '../../../components/HomeHover';
import { editorial as copy } from '../../../strings/editorial';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { changeLibrary } from '../../library/libraryApi';
import { useMenuPosition } from '../../library/useMenuPosition';
import { homeMetadata, homeTitle } from '../homeMetadata';
import { HomeVisibility, titleAccessDenied } from '../homeVisibility';
import { getMovie, movieKeys, type MovieSummary } from '../moviesApi';
import { MovieCard } from './MovieCard';
import { ProtectedImage } from './ProtectedImage';
import './homeCard.css';

type Props = { movie: MovieSummary; reason?: string; children?: ReactNode; catalog?: boolean; actions?: ReactNode };

export function HomeCard({ movie, reason, children, catalog, actions }: Props) {
  const { enabled } = useContext(HomeHover);
  const card = useRef<HTMLLIElement>(null);
  const { trigger, menu, open, setOpen } = useMenuPosition(card);
  const mousePreview = useRef(false);
  const focused = useRef<HTMLElement | null>(null);
  // A fresh read may remove a focused action. Recover locally before the route focus observer runs.
  function restoreFocus() {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body) {
      trigger.current?.focus({ preventScroll: true });
    }
  }
  useLayoutEffect(restoreFocus);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const id = useId();
  useEffect(() => {
    const cancel = () => clearTimeout(timer.current);
    const leave = (event: Event) => {
      if (event.target instanceof Node && !card.current?.contains(event.target)) {
        cancel();
        setOpen(false);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      cancel();
      if (card.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
      setOpen(false);
    };
    const hide = () => {
      if (document.hidden) {
        cancel();
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener('pointerdown', leave);
      document.addEventListener('focusin', leave);
      document.addEventListener('keydown', escape);
      document.addEventListener('visibilitychange', hide);
    }
    return () => {
      cancel();
      document.removeEventListener('pointerdown', leave);
      document.removeEventListener('focusin', leave);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [open, enabled, menu, setOpen, trigger]);

  return <li ref={card} className="home-card relative min-w-0 snap-start"
    onFocusCapture={event => {
      focused.current = event.target;
    }}
    onPointerEnter={event => {
      if (!enabled || open || event.pointerType !== 'mouse') return;
      timer.current = setTimeout(() => {
        // A deliberate selection or keyboard focus can keep another panel open across pointer moves.
        const home = card.current?.closest('main');
        if (document.hidden || home?.querySelector('.home-preview, .library-actions')) return;
        mousePreview.current = true;
        setOpen(true);
      }, 650);
    }}
    onPointerLeave={event => {
      // Touch ends the pointer before click. Unmounting here would tap through to the poster.
      if (event.pointerType !== 'mouse') return;
      clearTimeout(timer.current);
      if (mousePreview.current && !menu.current?.contains(document.activeElement)
        && !card.current?.querySelector('.preview-save:focus')) setOpen(false);
    }}>
    <MovieCard movie={movie} home={!catalog} reason={reason} />
    <button type="button" className="home-icon preview-trigger" ref={trigger}
      aria-label={(actions ? strings.library.more : copy.preview) + ' · ' + homeTitle(movie)}
      aria-expanded={open} aria-controls={open ? id : undefined}
      onPointerDown={event => {
        mousePreview.current = event.pointerType === 'mouse';
      }}
      onClick={event => {
        if (!event.detail) mousePreview.current = false;
        setOpen(!open);
      }}>•••</button>
    {open && <Preview movie={movie} id={id} panel={menu} restoreFocus={restoreFocus} actions={actions} />}
    {children}
  </li>;
}

// Only an open quick view reads one title. A summary cannot prove the caller's library status.
function Preview({ movie, id, panel, restoreFocus, actions }: {
  movie: MovieSummary; id: string; panel: React.RefObject<HTMLDivElement>; restoreFocus: () => void; actions?: ReactNode
}) {
  useLayoutEffect(restoreFocus);
  const apiClient = useApiClient();
  const { to, state } = useTitleDestination(movie.id);
  const cache = useQueryClient();
  const { withdraw } = useContext(HomeVisibility);
  const { user, generation } = useAuth();
  const identity = apiClient.getAuthenticationSnapshot();
  const detail = useQuery({
    queryKey: [...movieKeys.all, 'home-preview', user?.id, generation, movie.id],
    queryFn: ({ signal }) => getMovie(apiClient, movie.id, AbortSignal.any([signal, AbortSignal.timeout(8000)])),
    gcTime: 0, retry: false, refetchOnMount: 'always'
  });
  const change = useMutation({
    retry: false,
    onError: error => {
      // A write can finish after its preview was closed.
      if (titleAccessDenied(error)) withdraw(movie.id);
    },
    mutationFn: async (expected: null | 'PLANNING') => {
      // Recheck immediately before changing anything. A different tracking status belongs to the viewer.
      const fresh = await getMovie(apiClient, movie.id, AbortSignal.timeout(8000), identity ?? undefined);
      if (fresh.libraryStatus !== expected || fresh.status !== 'PUBLISHED') {
        await detail.refetch();
        return false;
      }
      const path = `/me/library/${movie.id}`;
      await changeLibrary(apiClient, cache, expected === null
        ? { path, method: 'PUT', json: { status: 'PLANNING' } }
        : { path, method: 'DELETE' }, identity);
      return true;
    }
  });
  const withdrawn = titleAccessDenied(detail.error) || titleAccessDenied(change.error)
    || (detail.data && detail.data.status !== 'PUBLISHED');
  useLayoutEffect(() => {
    if (!withdrawn) return;
    const card = panel.current?.closest('li');
    if (card?.contains(document.activeElement)) {
      card.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
    }
    withdraw(movie.id);
  }, [movie.id, panel, withdraw, withdrawn]);
  const title = detail.isError || withdrawn ? undefined : detail.data;
  const status = title?.libraryStatus;
  const canSave = status === null || status === 'PLANNING';
  const action = status === null ? copy.save : copy.remove;
  const busy = change.isPending || detail.isFetching;
  const save = () => {
    if (canSave && !busy) change.mutate(status);
  };
  const watch = title?.contentType === 'MOVIE' && title.videoStatus === 'READY'
    && title.episode?.videoStatus === 'READY' ? title.episode.id : null;
  return <>
    {canSave && <button type="button" className="home-icon preview-save" aria-label={action + ' · ' + homeTitle(movie)}
      aria-disabled={busy} data-saved={status === 'PLANNING'} onClick={save}>{status === null ? '+' : '✓'}</button>}
    <div ref={panel} id={id} role="group" aria-label={copy.preview} className="home-preview">
      {withdrawn ? <p role="alert" className="p-3">{copy.unavailable}</p> : <>
        <div className="preview-cover">
          {title?.backdropImage && <ProtectedImage art={title.backdropImage} />}
        </div>
        <div className="grid min-w-0 gap-2 p-3">
          <h3 className="text-lg font-bold">{movie.title}</h3>
          {actions}
          <p className="text-sm text-text-muted">{homeMetadata(movie)}</p>
          <p className="text-sm">{movie.genres.join(' · ')}</p>
          <p className="line-clamp-3 text-sm text-text-muted">{movie.description}</p>
          <div className="flex flex-wrap gap-2">
            {watch && <Link className="bg-accent text-on-accent" to={`/watch/${watch}`}>{copy.WATCH}</Link>}
            <Link className="bg-raised" to={to} state={state}>{strings.viewer.detail}</Link>
            {canSave && <button type="button" aria-disabled={busy} className="bg-raised" onClick={save}>
              {action}
            </button>}
          </div>
          {status && status !== 'UNKNOWN' && <p>{strings.library.statuses[status]}</p>}
          {detail.isPending && <p role="status">{copy.checking}</p>}
          {(detail.isError || status === 'UNKNOWN') && <p role="alert">{copy.checkFailed}</p>}
          {change.isError && <p role="alert">{strings.library.writeFailed}</p>}
          {change.isSuccess && <p role="status">{change.data ? strings.library.saved : copy.changed}</p>}
        </div>
      </>}
    </div>
  </>;
}
