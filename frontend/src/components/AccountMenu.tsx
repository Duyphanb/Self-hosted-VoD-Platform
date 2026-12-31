import { vietnameseStrings as strings } from '../strings/vi';
import { AccountInitial } from './AccountInitial';
import { HomeHover } from './HomeHover';
import { editorial } from '../strings/editorial';
import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';

interface AccountMenuProps {
  avatar?: boolean;
  studio?: boolean;
  isAdmin: boolean;
  pending: boolean;
  signOut: () => void;
}

export function AccountMenu({ avatar, studio, isAdmin, pending, signOut }: AccountMenuProps) {
  const { user } = useAuth();
  const hover = useContext(HomeHover);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const firstFocus = useRef<'first' | 'last'>('first');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const items = menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]');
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
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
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

  // A chosen item returns focus to the trigger first: on the current page it stays there, and on a new page the shell
  // then moves it to the page (the trigger is outside the main region).
  const closeToTrigger = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const item = 'yuume-nav-link block w-full rounded-control px-3 py-2 text-left hover:bg-surface';
  return (
    <div className="relative" ref={root}>
      <button
        aria-label={pending ? strings.auth.signingOut : [strings.layout.accountMenu, user?.displayName].join(' ')}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        // aria-disabled, not disabled: disabling the focused trigger would drop focus to the body while signing out.
        aria-disabled={pending || undefined}
        aria-live="polite"
        className="min-h-9 rounded-control border border-control-boundary px-3 aria-disabled:text-disabled-text"
        ref={trigger}
        onClick={() => {
          if (pending) return;
          firstFocus.current = 'first';
          setOpen(!open);
        }}
        onKeyDown={event => {
          if (pending) return;
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          firstFocus.current = event.key === 'ArrowUp' ? 'last' : 'first';
          setOpen(true);
        }}
        type="button"
      >
        <span className="block max-w-[min(60vw,15rem)] whitespace-normal text-left [overflow-wrap:anywhere]">
          {avatar || studio ? pending ? '…' : <AccountInitial name={user?.displayName} />
            : pending ? strings.auth.signingOut : user?.displayName ?? strings.layout.accountMenu}
        </span>
      </button>
      {open && !pending && (
        <div
          aria-label={strings.layout.accountMenu}
          className="absolute right-0 z-30 mt-2 w-max min-w-36 rounded-panel border border-control-boundary bg-raised p-1"
          id={id}
          onBlur={event => {
            if (!root.current?.contains(event.relatedTarget)) setOpen(false);
          }}
          onKeyDown={handleKeys}
          ref={menu}
          role="menu"
        >
          <NavLink className={item} onClick={closeToTrigger} role="menuitem" tabIndex={-1} to="/account">
            {strings.common.account}
          </NavLink>
          {avatar && <button className={item} type="button" role="menuitemcheckbox"
            tabIndex={-1} aria-checked={hover.enabled} onClick={hover.toggle}>
            <span aria-hidden="true">{hover.enabled ? '✓ ' : '○ '}</span>{editorial.hover}
          </button>}
          {isAdmin && (
            <NavLink className={item} onClick={closeToTrigger} role="menuitem" tabIndex={-1} to="/admin/titles">
              {strings.layout.admin}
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
            {strings.auth.signOut}
          </button>
        </div>
      )}
    </div>
  );
}
