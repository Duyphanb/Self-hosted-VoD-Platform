import { revisionText as r } from '../../../strings/revision';
import { vietnameseStrings as strings } from '../../../strings/vi';
import {
  useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject
} from 'react';
import { useBlocker } from 'react-router-dom';
import { FormExitGuardContext } from '../../../components/FormExitGuardContext';
import { Dialog } from '../../../components/Dialog';
import { Button } from '../../../components/Button';

/** Navigation may discard a draft, but cannot cancel a mutation already sent to the server. */
export function UnsavedMovieChanges({
  dirty, pending, allowNavigation, routeKey = location => location.pathname, children, onStay, onKeep, onDiscard
}: {
  children?: ReactNode;
  onStay?: () => void;
  onKeep?: () => void;
  onDiscard?: () => void | Promise<boolean>;
  routeKey?: (location: { pathname: string; search: string }) => string;
  dirty: boolean; pending: boolean; allowNavigation: RefObject<boolean>;
}) {
  const registerExitGuard = useContext(FormExitGuardContext);
  const latest = useRef({ dirty, pending });
  const signOutResolver = useRef<((proceed: boolean) => void) | null>(null);
  const [signOutRequested, setSignOutRequested] = useState(false);
  useLayoutEffect(() => {
    latest.current = { dirty, pending };
  }, [dirty, pending]);

  const confirmSignOut = useCallback(() => {
    if (allowNavigation.current || (!latest.current.dirty && !latest.current.pending)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      signOutResolver.current = resolve;
      setSignOutRequested(true);
    });
  }, [allowNavigation]);
  useEffect(() => registerExitGuard?.(confirmSignOut), [registerExitGuard, confirmSignOut]);
  useEffect(() => () => {
    signOutResolver.current?.(false);
  }, []);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => (dirty || pending) && !allowNavigation.current
    && routeKey(currentLocation) !== routeKey(nextLocation)
    // Automatic expiry/revocation redirects still take effect immediately.
    && nextLocation.pathname !== '/login' && nextLocation.pathname !== '/forbidden');

  useEffect(() => {
    if (!dirty && !pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (allowNavigation.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, pending, allowNavigation]);

  const stay = () => {
    onStay?.();
    if (blocker.state === 'blocked') blocker.reset();
    signOutResolver.current?.(false);
    signOutResolver.current = null;
    setSignOutRequested(false);
  };
  const discard = async () => {
    if (pending) return;
    if (!signOutRequested && onDiscard && await onDiscard() === false) {
      stay();
      return;
    }
    if (signOutRequested) {
      signOutResolver.current?.(true);
      signOutResolver.current = null;
      setSignOutRequested(false);
    } else if (blocker.state === 'blocked') blocker.proceed();
  };

  // A browser navigation can supersede a local discard prompt. Never mount two focus traps.
  return blocker.state === 'blocked' || signOutRequested
    ? <ExitDialog draftSignOut={signOutRequested && !!onKeep}
      onKeep={onKeep && !signOutRequested && blocker.state === 'blocked' ? () => {
        onKeep();
        blocker.proceed();
      } : undefined} onDiscard={discard} onStay={stay} pending={pending} />
    : children ?? null;
}

function ExitDialog({ onDiscard, onStay, pending, onKeep, draftSignOut }: {
  draftSignOut: boolean;
  onDiscard: () => void; onStay: () => void; pending: boolean; onKeep?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      labelledBy="discard-movie-heading"
      describedBy="discard-movie-description"
      dialogRef={dialogRef}
      initialFocusRef={cancelRef}
      onEscape={onStay}
    >
      <div className="grid gap-4">
        <h2 className="text-lg font-semibold text-text" id="discard-movie-heading">
          {pending ? strings.catalog.savingTitle : draftSignOut ? r.signOutPrompt : strings.catalog.discardPrompt}
        </h2>
        <p className="mt-3 text-text-muted" id="discard-movie-description">
          {pending ? strings.catalog.waitSave : draftSignOut ? r.signOutHelp : strings.catalog.unsaved}
        </p>
        {onKeep && !pending && <p className="text-sm text-text-muted">{r.keepHelp}</p>}
        <div className="mt-6 flex flex-wrap gap-3">
          <Button variant="secondary" onClick={onStay} ref={cancelRef} type="button">
            {pending ? strings.catalog.stay : strings.catalog.keepEditing}
          </Button>
          {onKeep && !pending && <Button variant="secondary" onClick={onKeep}>{r.keep}</Button>}
          {!pending && <Button variant="danger" onClick={onDiscard} type="button">
            {draftSignOut ? strings.auth.signOut : strings.catalog.discard}
          </Button>}
        </div>
      </div>
    </Dialog>
  );
}
