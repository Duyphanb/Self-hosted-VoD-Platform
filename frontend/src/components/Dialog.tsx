import type { PropsWithChildren, RefObject } from 'react';
import { useModalFocus } from './useModalFocus';

interface DialogProps extends PropsWithChildren {
  wide?: boolean;
  labelledBy: string;
  describedBy: string;
  dialogRef: RefObject<HTMLDivElement>;
  initialFocusRef: RefObject<HTMLElement>;
  onEscape: () => void;
  returnFocus?: () => void;
}

export function Dialog({
  labelledBy,
  describedBy,
  dialogRef,
  initialFocusRef,
  onEscape,
  returnFocus,
  wide,
  children
}: DialogProps) {
  useModalFocus({ dialogRef, initialFocusRef, onEscape, returnFocus });
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-bg/80 p-4"
      onMouseDown={event => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      <div
        aria-describedby={describedBy}
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={`min-w-0 w-full rounded-panel border border-control-boundary bg-raised p-4 text-text sm:p-6 ${wide ? 'max-w-3xl' : 'max-w-lg'}`}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}
