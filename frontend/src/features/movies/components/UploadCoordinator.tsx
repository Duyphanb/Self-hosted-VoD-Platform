import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '../../../components/Button';
import { batchText as t } from '../../../strings/batch';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { batchPath, sendBatch, UploadContext, type Batch, type Coordinator } from '../batchUpload';
import { episodeKey } from '../catalogAdminApi';
import { movieKeys } from '../moviesApi';

/** Lives above both shells. The session, never the URL or persistent storage, owns each File. */
export function UploadCoordinator({ children }: { children: ReactNode }) {
  const apiClient = useApiClient();
  const { user, generation } = useAuth();
  const { pathname } = useLocation();
  const cache = useQueryClient();
  const owner = user?.roles.includes('ROLE_ADMIN') ? `${user.id}/${generation}` : null;
  const [saved, setSaved] = useState<(Batch & { owner: string }) | null>(null);
  const active = useRef<AbortController | null>(null);
  const halted = useRef(false);
  const batch = saved?.owner === owner ? saved : null;
  if (saved && !batch) setSaved(null);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [owner]);
  useEffect(() => {
    if (!batch) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [batch]);

  const start: Coordinator['start'] = (title, rows, origin) => {
    if (active.current || !owner || batch || !rows.length) return;
    const controller = new AbortController();
    active.current = controller;
    halted.current = false;
    setSaved({ owner, title, origin, rows: rows.map(row => ({ ...row, phase: 'queued' })), state: 'running' });
    void sendBatch(apiClient, title, rows, controller.signal, () => halted.current, (index, update) => {
      if (controller.signal.aborted) return;
      setSaved(current => current && current.owner === owner ? { ...current,
        rows: current.rows.map((row, i) => i === index ? { ...row, ...update } : row) } : current);
      if (update.phase === 'accepted') void cache.invalidateQueries({ queryKey: ['encoding-queue'] });
    }).then(done => {
      if (controller.signal.aborted) return;
      active.current = null;
      setSaved(current => current?.owner === owner ? { ...current, state: done ? 'finished' : 'paused' } : current);
      void cache.invalidateQueries({ queryKey: movieKeys.all });
      void cache.invalidateQueries({ queryKey: episodeKey });
    });
  };
  const stop = () => {
    halted.current = true;
    setSaved(current => current?.state === 'running' ? { ...current, state: 'stopping' } : current);
  };
  const clear = () => {
    if (!active.current) setSaved(null);
  };
  return <UploadContext.Provider value={{ batch, start, stop, clear }}>
    {batch && pathname !== batchPath(batch.title.id) &&
      <aside className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 border-b border-line bg-surface p-3">
        <Link to={batchPath(batch.title.id)} state={batch.origin}
          className="min-w-0 text-accent underline [overflow-wrap:anywhere]">
          {t.tray} · {batch.title.title} · {batch.title.partLabel}
        </Link>
        <span role="status">{t.tally(batch.rows.filter(row => row.phase === 'accepted').length, batch.rows.length)}</span>
        {batch.state === 'running' && <Button variant="secondary" onClick={stop}>{t.stop}</Button>}
        {batch.state === 'stopping' && <span>{t.stopping}</span>}
      </aside>}
    {children}
  </UploadContext.Provider>;
}
