import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, type PropsWithChildren } from 'react';
import { editorial } from '../../../strings/editorial';
import { HomeVisibility } from '../homeVisibility';

export function CardVisit({ home, list, children }: PropsWithChildren<{ home?: boolean; list?: boolean }>) {
  const cache = useQueryClient();
  const [withdrawn, setWithdrawn] = useState<ReadonlySet<string>>(() => new Set());
  const [announced, setAnnounced] = useState(0);
  const withdraw = useCallback((id: string) => {
    setWithdrawn(previous => previous.has(id) ? previous : new Set(previous).add(id));
  }, []);
  useEffect(() => {
    if (!withdrawn.size) return;
    // Only the mounted availability tab is active. The personal row refreshes outside the cache.
    void cache.invalidateQueries({
      type: 'active',
      predicate: ({ queryKey: [key, view] }) => home
        ? key === 'editorial' || key === 'home-availability' || key === 'progress'
        : list ? key === '/me/lists' : key === 'movies' && view === 'viewer'
    });
    const timer = setTimeout(() => setAnnounced(withdrawn.size), 5000);
    return () => clearTimeout(timer);
  }, [withdrawn, cache, home, list]);
  return <HomeVisibility.Provider value={{ withdrawn, withdraw }}>
    {children}
    {withdrawn.size > announced && <p role="alert" className="pointer-events-none fixed inset-x-4 bottom-4 z-30
      mx-auto w-fit rounded-control bg-raised p-3 text-sm text-text">{editorial.unavailable}</p>}
  </HomeVisibility.Provider>;
}
