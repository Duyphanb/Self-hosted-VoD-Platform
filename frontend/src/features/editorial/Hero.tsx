import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LinkButton } from '../../components/Button';
import { ErrorState, LoadingState } from '../../components/StateViews';
import { editorial as copy } from '../../strings/editorial';
import { vietnameseStrings as strings } from '../../strings/vi';
import { ProtectedImage } from '../movies/components/ProtectedImage';
import type { Slide } from './editorial';
import './hero.css';

const interval = 2500;
const motion = '(prefers-reduced-motion: reduce)';

function observePreferences(notify: () => void) {
  const media = window.matchMedia?.(motion);
  media?.addEventListener('change', notify);
  document.addEventListener('visibilitychange', notify);
  return () => {
    media?.removeEventListener('change', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

function preference() {
  return window.matchMedia?.(motion).matches ? 'reduce' : document.hidden ? 'hidden' : 'normal';
}

type HeroProps = {
  slides?: Slide[];
  error: unknown;
  retry: () => void;
  fetching: boolean;
  settled: boolean;
};

const heading = 'line-clamp-2 text-[clamp(1.875rem,3.6vw,3.75rem)] font-bold leading-tight tracking-tight';

export function Hero({ slides, error, retry, fetching, settled }: HeroProps) {
  // The user's rotation preference belongs to this Home visit, across retries and empty results.
  const [paused, pause] = useState(false);
  const section = useRef<HTMLElement>(null);
  return <section aria-label={copy.hero} ref={section} tabIndex={-1} onFocusCapture={() => pause(true)}
    className="home-hero relative isolate grid min-w-0 grid-cols-1 overflow-auto
      [overflow-wrap:anywhere]">
    {error ? <div className="m-auto w-full max-w-xl">
      <ErrorState error={error} title={copy.heroFailed} onRetry={() => {
        section.current?.focus({ preventScroll: true });
        retry();
      }} isRetrying={fetching} />
    </div> : !slides ? <div key="loading" className="m-auto w-full p-6">
      <LoadingState label={copy.heroLoading}>
        <div className="mb-6 h-12 w-2/3 rounded-control bg-raised" />
        <div className="h-10 w-28 rounded-control bg-raised" />
      </LoadingState>
    </div> : !slides.length ? <div className="home-hero-copy self-center">
      <h2 className={heading}>{copy.explore}</h2>
      <p>{copy.browseHint}</p>
      <LinkButton className="hero-primary w-fit" to="/titles">{strings.viewer.browse}</LinkButton>
    </div> : <Carousel slides={slides} settled={settled} paused={paused} pause={pause} />}
  </section>;
}

function Carousel({ slides, settled, paused, pause }: {
  slides: Slide[];
  settled: boolean;
  paused: boolean;
  pause: (value: boolean) => void;
}) {
  const [selected, select] = useState(slides[0].titleId);
  const [hover, setHover] = useState(false);
  const [announcement, announce] = useState<{ source: Slide[]; text: string }>();
  const pointerIntent = useRef<boolean>();
  const preview = useRef<HTMLDivElement>(null);
  const mode = useSyncExternalStore(observePreferences, preference);
  const index = Math.max(0, slides.findIndex(item => item.titleId === selected));
  const current = slides[index];
  const next = slides[(index + 1) % slides.length];
  const rotation = slides.length > 1 && !paused && !hover && mode === 'normal';
  const [readyForPreview, allowPreview] = useState(false);
  useEffect(() => {
    if (!settled || !rotation || !next.backdrop || readyForPreview) return;
    // Let the first visible poster observers register before admitting speculative work.
    const timer = setTimeout(() => allowPreview(true), 200);
    return () => clearTimeout(timer);
  }, [settled, rotation, next.backdrop, readyForPreview]);
  const speculate = rotation && settled && readyForPreview && next.backdrop !== null;

  // Preserve a full interval after hover, visibility or motion changes. A pending image
  // can extend only this turn, and is promoted in place instead of starting a second GET.
  useEffect(() => {
    if (!rotation) return;
    const advance = () => select(next.titleId);
    let timer = setTimeout(() => {
      const image = preview.current?.querySelector('img');
      if (image && (!image.src || !image.complete)) timer = setTimeout(advance, 1000);
      else advance();
    }, interval);
    return () => clearTimeout(timer);
  }, [rotation, current.titleId, next.titleId]);

  function step(delta: number) {
    const target = (index + delta + slides.length) % slides.length;
    pause(true);
    select(slides[target].titleId);
    announce({ source: slides, text: copy.position(target + 1, slides.length, slides[target].title) });
  }

  return <div onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
    className="relative grid min-w-0 grid-cols-1 items-center">
    {(speculate ? [current, next] : [current]).map(item => item.backdrop && (
      <div key={item.titleId} aria-hidden="true" ref={item === next && speculate ? preview : undefined}
        className={item === current ? 'absolute inset-0 -z-20' : 'invisible absolute inset-0 -z-20'}>
        <ProtectedImage art={item.backdrop} priority={item === current ? 'high' : 'low'} />
      </div>
    ))}
    <div aria-hidden="true" className="hero-shade absolute inset-0 -z-10" />
    {slides.length > 1 && <div role="group" className="hero-controls" aria-label={copy.controls}>
      {[-1, 1].map(direction => <button type="button" key={direction}
        className={direction === -1 ? 'hero-arrow hero-back' : 'hero-arrow hero-forward'}
        aria-label={direction === -1 ? copy.previous : copy.next} onClick={() => step(direction)}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d={direction === -1 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>)}
      <div className="hero-indicators" aria-hidden="true">
        {slides.map((item, i) => <span key={item.titleId} data-active={i === index}>
          {i === index && <span key={next.titleId} className={rotation ? 'hero-timer' : ''}
            style={{ animationDuration: interval + 'ms' }} />}
        </span>)}
      </div>
      <div className="hero-status">
        <span className="text-sm tabular-nums">{index + 1} / {slides.length}</span>
        <button type="button" aria-label={paused || mode === 'reduce' ? copy.play : copy.pause}
          aria-disabled={mode === 'reduce'} title={mode === 'reduce' ? copy.reduced : paused ? copy.play : copy.pause}
          onPointerDown={() => {
            pointerIntent.current = !paused;
          }}
          onClick={event => {
            if (mode !== 'reduce') {
              announce(undefined);
              pause(event.detail ? pointerIntent.current ?? !paused : !paused);
            }
            pointerIntent.current = undefined;
          }}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
            <path d={paused || mode === 'reduce' ? 'M3 1L15 8 3 15Z' : 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z'} />
          </svg>
        </button>
      </div>
    </div>}
    <div className="home-hero-copy">
      <p className="flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.16em]">
        <span aria-hidden="true">✦</span>{copy.selection}
      </p>
      <h2 className={heading} title={current.title}>{current.title}</h2>
      <div className="flex flex-wrap gap-2">
        <LinkButton className="hero-primary" to={`/watch/${current.episodeId}`}>
          <svg aria-hidden="true" height="20" width="20" viewBox="0 0 20 20" className="mr-2">
            <path d="M5 2.8Q5 1.4 6.4 2.2L18 9.25Q19 10 18 10.75L6.4 17.8Q5 18.6 5 17.2Z" fill="currentColor" />
          </svg>
          {copy[current.action]}
        </LinkButton>
        <LinkButton className="hero-detail" variant="secondary" to={`/titles/${current.titleId}`}>
          {strings.viewer.detail}
        </LinkButton>
      </div>
    </div>
    <span className="sr-only left-0 top-0" aria-live="polite" aria-atomic="true">
      {paused && announcement?.source === slides ? announcement.text : ''}
    </span>
  </div>;
}
