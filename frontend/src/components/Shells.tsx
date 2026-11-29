import { useEffect, useRef, type PropsWithChildren } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { AccountMenu } from './AccountMenu';

export function ShellHeader({ initializing, authenticated, isAdmin, pending, signOut }: {
  initializing: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  pending: boolean;
  signOut: () => void;
}) {
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = header.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const height = getComputedStyle(element).position === 'sticky' ? element.offsetHeight : 0;
      document.documentElement.style.setProperty('--shell-header-height', `${height}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      document.documentElement.style.removeProperty('--shell-header-height');
    };
  }, []);

  const link = 'yuume-nav-link inline-flex min-h-9 items-center rounded-control px-2 text-text';
  return (
    <header className="z-20 border-b border-line bg-surface lg:sticky lg:top-0" ref={header}>
      <div className="shell-frame flex flex-wrap items-center gap-x-5 gap-y-2 py-3">
        <Link
          className="inline-flex min-h-9 items-center text-2xl font-extrabold tracking-[-0.03em]"
          to={authenticated ? '/titles' : '/'}
        >
          Yuumé
        </Link>
        <nav aria-busy={initializing} aria-label="Primary navigation" className="flex flex-wrap gap-1 text-metadata">
          {!initializing && (authenticated ? (
            <>
              <NavLink className={link} end to="/titles">Movies</NavLink>
              <NavLink className={link} to="/continue-watching">Continue watching</NavLink>
            </>
          ) : !pending && (
            <>
              <NavLink className={link} to="/login">Sign in</NavLink>
              <NavLink className={link} to="/register">Register</NavLink>
            </>
          ))}
        </nav>
        {!initializing && (authenticated || pending) && (
          <div className="ml-auto text-metadata">
            <AccountMenu isAdmin={isAdmin} pending={pending} signOut={signOut} />
          </div>
        )}
      </div>
    </header>
  );
}

export function ViewerShell({ children }: PropsWithChildren) {
  return <div className="shell-frame min-w-0 py-8 lg:py-12">{children}</div>;
}

export function GuestShell({ children }: PropsWithChildren) {
  return <div className="shell-frame min-w-0 py-8 lg:py-12">{children}</div>;
}

export function AdminShell({ children }: PropsWithChildren) {
  return (
    <div className="shell-frame grid min-w-0 gap-6 py-8 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-0">
      <nav
        aria-label="Administration"
        className="flex flex-wrap self-start border-b border-line pb-3 lg:border-b-0 lg:pr-6"
      >
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/titles"
        >
          Content
        </NavLink>
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
