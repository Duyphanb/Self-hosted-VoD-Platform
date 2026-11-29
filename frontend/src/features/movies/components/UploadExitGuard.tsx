import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useBlocker } from 'react-router-dom';
import { Dialog } from '../../../components/Dialog';
import { Button } from '../../../components/Button';

/** Checking/saving must settle before leaving; only an active sender can be cancelled. */
export function UploadExitGuard({ pending, sending, cancel, outcomeRef, statusRef }: {
  pending: boolean; sending: boolean; cancel: () => boolean;
  outcomeRef: RefObject<HTMLDivElement>; statusRef: RefObject<HTMLDivElement>;
}) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => pending
    && currentLocation.pathname !== nextLocation.pathname
    && nextLocation.pathname !== '/login' && nextLocation.pathname !== '/forbidden');
  useEffect(() => {
    if (!pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [pending]);
  useLayoutEffect(() => {
    // A response while the dialog is open cancels the navigation, never proceeds.
    if (!pending && blocker.state === 'blocked') blocker.reset();
  }, [pending, blocker]);
  return pending && blocker.state === 'blocked'
    ? <UploadExitDialog sending={sending} onStay={blocker.reset}
      returnFocus={() => (pending ? statusRef.current : outcomeRef.current)?.focus()}
      onLeave={() => { if (cancel()) blocker.proceed(); }} />
    : null;
}

function UploadExitDialog({ sending, onStay, onLeave, returnFocus }: {
  sending: boolean; onStay: () => void; onLeave: () => void; returnFocus: () => void;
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
        <h2 id="leave-upload-heading">Upload in progress</h2>
      <p className="mt-3" id="leave-upload-description">Wait for the upload result before leaving. Cancelling does not roll back server work.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="secondary" onClick={onStay} ref={stayRef} type="button">Stay on page</Button>
        {sending ? <Button variant="secondary" onClick={onLeave} type="button">Cancel upload and leave</Button> : null}
      </div>
      </div>
    </Dialog>
  );
}
