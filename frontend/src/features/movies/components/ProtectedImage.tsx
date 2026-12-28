import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { choose, type Artwork } from '../artwork';
import { images } from '../imageCache';

// A denial does not distinguish withdrawal from a missing object. Refresh only affected active views.
function containsArt(data: unknown, art: Artwork): boolean {
  if (data === art) return true;
  return !!data && typeof data === 'object' && Object.values(data).some(value => containsArt(value, art));
}

export function ProtectedImage({ art, fallback, priority = 'auto' }: {
  art: Artwork;
  fallback?: Artwork | null;
  priority?: 'high' | 'auto' | 'low';
}) {
  const urgency = useRef(priority);
  useLayoutEffect(() => {
    urgency.current = priority;
  }, [priority]);
  const queries = useQueryClient();
  const client = useApiClient();
  const { user, generation } = useAuth();
  const scope = user?.roles.join();
  const location = useLocation();
  const ref = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const image = ref.current;
    const box = image?.parentElement;
    if (!image || !box || !user?.id) return;
    const cache = images(client);
    if (!cache) return;
    let release: (() => void) | undefined;
    let fallbackRelease: (() => void) | undefined;
    let key = '';
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      clearTimeout(timer);
      fallbackRelease?.();
      fallbackRelease = undefined;
      release?.();
      release = undefined;
      key = '';
    };
    const attach = (url: string | null) => {
      if (url && cache.current()) image.src = url;
      else image.removeAttribute('src');
    };
    const requestFallback = () => {
      if (!fallback) return;
      fallbackRelease?.();
      const { width, height } = box.getBoundingClientRect();
      const size = choose(fallback, width, height, window.devicePixelRatio || 1);
      fallbackRelease = cache.subscribe(fallback.grant, size, attach, requestFallback);
    };
    const show = (url: string | null, failure?: 'denied' | 'unavailable') => {
      // A retry withdraws only the frame. Its backdrop has a separate proof and subscription.
      if (url) {
        fallbackRelease?.();
        fallbackRelease = undefined;
      }
      if (!fallbackRelease) attach(url);
      if (failure === 'denied') {
        void queries.invalidateQueries({
          predicate: query => query.isActive() && containsArt(query.state.data, art)
        });
      }
      if (failure && !fallbackRelease) requestFallback();
    };
    const load = () => {
      const { width, height } = box.getBoundingClientRect();
      const size = choose(art, width, height, window.devicePixelRatio || 1);
      if (size.path === key) return;
      stop();
      key = size.path;
      release = cache.subscribe(art.grant, size, show, () => {
        key = '';
        load();
      }, () => urgency.current === 'low');
    };
    const observer = new IntersectionObserver(entries => {
      if (entries.at(-1)?.isIntersecting) load();
      else stop();
    });
    const resize = new ResizeObserver(() => {
      clearTimeout(timer);
      if (release) timer = setTimeout(load, 180);
    });
    // Admit the visible current backdrop before the rail observers run. Promotion from
    // speculative to current keeps the existing subscription and any in-flight transfer.
    if (urgency.current === 'high') {
      const { top, bottom } = box.getBoundingClientRect();
      if (bottom > 0 && top < window.innerHeight) load();
    }
    observer.observe(box);
    resize.observe(box);
    image.onerror = () => {
      if (!image.hasAttribute('src')) return;
      const canFallback = fallback && !fallbackRelease;
      stop();
      if (canFallback) show(null, 'unavailable');
    };
    return () => {
      image.onerror = null;
      observer.disconnect();
      resize.disconnect();
      stop();
    };
  }, [art, client, fallback, location.key, queries, generation, scope, user?.id]);
  return <img ref={ref} alt="" decoding="async" className="absolute inset-0 h-full w-full rounded-[inherit] object-cover
    [&:not([src])]:hidden" />;
}
