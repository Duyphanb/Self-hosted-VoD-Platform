import { useContext, useRef } from 'react';
import { UNSAFE_DataRouterContext } from 'react-router-dom';
import { UnsavedMovieChanges } from '../movies/components/UnsavedMovieChanges';

export function DraftGuard({ dirty, pending, keep, discard }: {
  dirty: boolean; pending: boolean; keep(): void; discard(): void | Promise<boolean>;
}) {
  const allowed = useRef(false);
  const router = useContext(UNSAFE_DataRouterContext);
  return router ? <UnsavedMovieChanges allowNavigation={allowed} dirty={dirty} pending={pending}
    onKeep={keep} onDiscard={discard} routeKey={location => location.pathname + location.search} /> : null;
}
