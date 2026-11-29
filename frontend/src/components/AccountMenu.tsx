import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink } from 'react-router-dom';

interface AccountMenuProps {
  isAdmin: boolean;
  pending: boolean;
  signOut: () => void;
}

export function AccountMenu({ isAdmin, pending, signOut }: AccountMenuProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const firstFocus = useRef<'first' | 'last'>('first');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const items = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (items?.length) {
      items[firstFocus.current === 'first' ? 0 : items.length - 1].focus();
    }
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  const handleKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const current = items.findIndex(item => item === document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      trigger.current?.focus();
      setOpen(false);
      return;
    }
    const destinations: Record<string, number> = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: (current + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1
    };
    if (Object.prototype.hasOwnProperty.call(destinations, event.key)) {
      event.preventDefault();
      items[destinations[event.key]]?.focus();
    }
  };

  const item = 'yuume-nav-link block w-full rounded-control px-3 py-2 text-left hover:bg-surface';
  return (
    <div className="relative" ref={root}>
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-live="polite"
        className="min-h-9 rounded-control border border-control-boundary px-3 disabled:text-disabled-text"
        disabled={pending}
        ref={trigger}
        onClick={() => {
          firstFocus.current = 'first';
          setOpen(!open);
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          firstFocus.current = event.key === 'ArrowUp' ? 'last' : 'first';
          setOpen(true);
        }}
        type="button"
      >
        {pending ? 'Signing out…' : 'Account menu'}
      </button>
      {open && !pending && (
        <div
          aria-label="Account menu"
          className="absolute right-0 z-30 mt-2 w-max min-w-36 rounded-panel border border-control-boundary bg-raised p-1"
          id={id}
          onBlur={event => {
            if (!root.current?.contains(event.relatedTarget)) setOpen(false);
          }}
          onKeyDown={handleKeys}
          ref={menu}
          role="menu"
        >
          <NavLink className={item} onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} to="/account">
            Account
          </NavLink>
          {isAdmin && (
            <NavLink className={item} onClick={() => setOpen(false)} role="menuitem" tabIndex={-1} to="/admin/titles">
              Admin
            </NavLink>
          )}
          <button
            className={item}
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              signOut();
            }}
            role="menuitem"
            tabIndex={-1}
            type="button"
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
