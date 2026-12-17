import { vietnameseStrings as strings } from '../strings/vi';
import { useEffect, useRef, type PropsWithChildren, type RefObject } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { AccountMenu } from './AccountMenu';
import { SearchBox } from '../features/search/SearchBox';


export function ShellHeader({ initializing, authenticated, isAdmin, pending, searchEnabled, signOut }: {
  initializing: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  pending: boolean;
  searchEnabled: boolean;
  signOut: () => void;
}) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const current = location.pathname !== '/titles' ? '' : params.has('anime') ? 'anime' : params.get('section');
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
  const showSearch = !initializing && authenticated && !pending && searchEnabled;
  return (
    <header className="z-20 border-b border-line bg-surface lg:sticky lg:top-0" ref={header}>
      <div className="shell-frame flex flex-wrap items-center gap-x-5 gap-y-2 py-3">
        <Link
          className="inline-flex min-h-9 items-center text-2xl font-extrabold tracking-[-0.03em]"
          to={authenticated ? '/home' : '/'}
        >
          Yuumé
        </Link>
        <nav aria-busy={initializing} aria-label={strings.layout.mainNav} className="flex flex-wrap gap-1 text-metadata">
          {!initializing && (authenticated ? (
            <>
              <NavLink className={link} to="/home">{strings.layout.home}</NavLink>
              <Link className={link} aria-current={current === 'movies' ? 'page' : undefined}
                to="/titles?section=movies&type=MOVIE">{strings.viewer.movies}</Link>
              <Link className={link} aria-current={current === 'series' ? 'page' : undefined}
                to="/titles?section=series&type=TV_SEASON&type=OVA&type=ONA&type=SPECIAL">{strings.viewer.series}</Link>
              <Link className={link} aria-current={current === 'anime' ? 'page' : undefined}
                to="/titles?anime=1">{strings.viewer.anime}</Link>
              {!searchEnabled && <Link className={link} to="/titles">{strings.layout.browse}</Link>}
            </>
          ) : !pending && (
            <>
              <NavLink className={link} to="/login">{strings.auth.signIn}</NavLink>
              <NavLink className={link} to="/register">{strings.auth.register}</NavLink>
            </>
          ))}
        </nav>
        {showSearch && <SearchBox />}
        {!initializing && authenticated && <NavLink className={link} to="/library">{strings.library.nav}</NavLink>}
        {!initializing && (authenticated || pending) && (
          <div className={showSearch ? 'ml-auto text-metadata lg:ml-0' : 'ml-auto text-metadata'}>
            <AccountMenu isAdmin={isAdmin} pending={pending} signOut={signOut} />
          </div>
        )}
      </div>
    </header>
  );
}

interface ShellProps extends PropsWithChildren {
  mainRef: RefObject<HTMLElement>;
}

/** The skip link's target; it holds only page content, so shell navigation stays outside it. */
function MainRegion({ mainRef, className, children }: ShellProps & { className: string }) {
  return (
    <main className={className} id="main-content" ref={mainRef} tabIndex={-1}>
      {children}
    </main>
  );
}

export function ViewerShell({ mainRef, children }: ShellProps) {
  return <MainRegion className="shell-frame min-w-0 py-8 lg:py-12" mainRef={mainRef}>{children}</MainRegion>;
}

export function GuestShell({ mainRef, children }: ShellProps) {
  return <MainRegion className="shell-frame min-w-0 py-8 lg:py-12" mainRef={mainRef}>{children}</MainRegion>;
}

export function AdminShell({ mainRef, children }: ShellProps) {
  return (
    <div className="shell-frame grid min-w-0 gap-6 py-8 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-0">
      <nav
        aria-label={strings.layout.administration}
        className="flex flex-wrap self-start border-b border-line pb-3 lg:border-b-0 lg:pr-6"
      >
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/titles"
        >
          {strings.layout.content}
        </NavLink>
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/franchises"
        >
          {strings.admin.franchises}
        </NavLink>
      </nav>
      <MainRegion className="min-w-0" mainRef={mainRef}>{children}</MainRegion>
    </div>
  );
}
