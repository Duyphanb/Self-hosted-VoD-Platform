import { vietnameseStrings as strings } from '../../../strings/vi';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useBlocker } from 'react-router-dom';
import { Dialog } from '../../../components/Dialog';
import { Button } from '../../../components/Button';
import { FormExitGuardContext } from '../../../components/FormExitGuardContext';

/** Checking/saving must settle before leaving; only an active sender can be cancelled. */
export function UploadExitGuard({ pending, sending, cancel, outcomeRef, statusRef }: {
  pending: boolean; sending: boolean; cancel: () => boolean;
  outcomeRef: RefObject<HTMLDivElement>; statusRef: RefObject<HTMLDivElement>;
}) {
  const registerExitGuard = useContext(FormExitGuardContext);
  const [signOutOpener, setSignOutOpener] = useState<HTMLElement | null>(null);
  const signOutResolver = useRef<((proceed: boolean) => void) | null>(null);
  const finishSignOut = useCallback((proceed: boolean) => {
    signOutResolver.current?.(proceed);
    signOutResolver.current = null;
    setSignOutOpener(null);
  }, []);
  useLayoutEffect(() => registerExitGuard?.(() => {
    if (!pending) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      signOutResolver.current = resolve;
      const opener = document.activeElement;
      setSignOutOpener(opener instanceof HTMLElement ? opener : document.body);
    });
  }), [pending, registerExitGuard]);
  useLayoutEffect(() => () => {
    signOutResolver.current?.(false);
  }, []);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => pending
    && currentLocation.pathname !== nextLocation.pathname
    && nextLocation.pathname !== '/login' && nextLocation.pathname !== '/forbidden');
  useEffect(() => {
    if (!pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [pending]);
  useLayoutEffect(() => {
    // A response while the dialog is open cancels the navigation, never proceeds.
    if (!pending && blocker.state === 'blocked') blocker.reset();
    if (pending || !signOutOpener) return;
    // Let the committed dialog's focus callback see the terminal phase before closing it.
    let active = true;
    queueMicrotask(() => {
      if (active) finishSignOut(false);
    });
    return () => {
      active = false;
    };
  }, [pending, blocker, signOutOpener, finishSignOut]);

  if (signOutOpener) {
    return <UploadExitDialog signingOut sending={sending} onStay={() => finishSignOut(false)}
      returnFocus={() => {
        if (pending && signOutOpener.isConnected) signOutOpener.focus();
        else (outcomeRef.current ?? statusRef.current)?.focus();
      }}
      onLeave={() => { if (cancel()) finishSignOut(true); }} />;
  }
  if (blocker.state !== 'blocked') return null;
  return <UploadExitDialog sending={sending} onStay={blocker.reset}
    returnFocus={() => (pending ? statusRef.current : outcomeRef.current ?? statusRef.current)?.focus()}
    onLeave={() => { if (cancel()) blocker.proceed(); }} />;
}

function UploadExitDialog({ signingOut = false, sending, onStay, onLeave, returnFocus }: {
  signingOut?: boolean; sending: boolean; onStay: () => void; onLeave: () => void; returnFocus: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const stayRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // The focused leave button can disappear when sending finishes.
    if (!sending) stayRef.current?.focus();
  }, [sending]);
  return (
    <Dialog
      labelledBy="leave-upload-heading"
      describedBy="leave-upload-description"
      dialogRef={dialogRef}
      initialFocusRef={stayRef}
      onEscape={onStay} returnFocus={returnFocus}
    >
      <div className="grid gap-4">
        <h2 id="leave-upload-heading">{strings.upload.inProgress}</h2>
        <p id="leave-upload-description">
          {signingOut ? strings.upload.waitBeforeSigningOut : strings.upload.waitBeforeLeaving}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={onStay} ref={stayRef}>{strings.catalog.stay}</Button>
          {sending ? <Button variant="danger" onClick={onLeave}>
            {signingOut ? strings.upload.cancelAndSignOut : strings.upload.cancelAndLeave}
          </Button> : null}
        </div>
      </div>
    </Dialog>
  );
}
