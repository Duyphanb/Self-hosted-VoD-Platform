import type { PropsWithChildren, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocus } from './useModalFocus';

interface DialogProps extends PropsWithChildren {
  wide?: boolean;
  portal?: boolean;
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
  portal,
  children
}: DialogProps) {
  useModalFocus({ dialogRef, initialFocusRef, onEscape, returnFocus });
  const content = (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto overscroll-contain bg-bg/80 p-4"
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
  return portal ? createPortal(content, document.body) : content;
}
