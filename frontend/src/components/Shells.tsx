import { vietnameseStrings as strings } from '../strings/vi';
import { useEffect, useRef, type PropsWithChildren, type RefObject } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { editorial } from '../strings/editorial';
import { workspace } from '../strings/adminWorkspace';
import { AccountMenu } from './AccountMenu';
import { SearchBox } from '../features/search/SearchBox';

const link = 'yuume-nav-link inline-flex min-h-9 items-center rounded-control px-2 text-text';

function CatalogLinks({ current }: { current?: string | null }) {
  return <>
    <Link className={link} aria-current={current === 'movies' ? 'page' : undefined}
      to="/titles?section=movies&type=MOVIE">{strings.viewer.movies}</Link>
    <Link className={link} aria-current={current === 'series' ? 'page' : undefined}
      to="/titles?section=series&type=TV_SEASON&type=OVA&type=ONA&type=SPECIAL">{strings.viewer.series}</Link>
    <Link className={link} aria-current={current === 'anime' ? 'page' : undefined}
      to="/titles?anime=1">{strings.viewer.anime}</Link>
    <NavLink className={link} to="/collections">{editorial.collections}</NavLink>
  </>;
}

function HomeBrand() {
  return <span className="home-brand">Yuu<span>mé</span></span>;
}

export function HomeFooter() {
  const { pathname } = useLocation();
  return <footer className="shell-frame flex flex-wrap items-center gap-3 border-t border-line py-5 text-sm">
    <span className="mr-auto"><HomeBrand /></span>
    {/^\/titles\/?$/i.test(pathname) ? <NavLink className={link} to="/collections">{editorial.collections}</NavLink>
      : <CatalogLinks />}
  </footer>;
}

export function ShellHeader({ viewer, initializing, authenticated, isAdmin, pending, searchEnabled, signOut }: {
  viewer: boolean;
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

  // Reserve the signed-in header while a protected viewer route restores its session.
  // No focus targets, account data or network work until authentication succeeds.
  const reserving = initializing && searchEnabled && !/^\/(admin|forbidden)(\/|$)/i.test(location.pathname);
  const managing = authenticated && isAdmin && /^\/admin(?:\/|$)/i.test(location.pathname);
  const showSearch = !initializing && authenticated && !pending && searchEnabled;
  return (
    <header className="z-20 border-b border-line bg-surface lg:sticky lg:top-0" ref={header}>
      <div className="shell-frame flex flex-wrap items-center gap-x-5 gap-y-2 py-3">
        <Link
          className="inline-flex min-h-9 items-center text-2xl font-extrabold tracking-[-0.03em]"
          to={managing ? '/admin/titles' : authenticated ? '/home' : '/'}
        >
          {viewer ? <HomeBrand /> : 'Yuumé'}
        </Link>
        {managing ? <>
          <span className="border-l border-line pl-4 font-semibold text-pink-300">{strings.layout.admin}</span>
          <Link className={link} to="/home"><span aria-hidden="true" className="mr-2">←</span>{workspace.home}</Link>
        </> : <nav aria-busy={initializing} aria-label={strings.layout.mainNav} className="flex flex-wrap gap-1 text-metadata">
          {reserving && (viewer ? [strings.layout.home, editorial.discover, strings.library.nav]
            : [strings.layout.home, strings.viewer.movies, strings.viewer.series, strings.viewer.anime,
              editorial.collections]).map(text => (
            <span key={text} aria-hidden="true" className={link + ' invisible'}>{text}</span>
          ))}
          {!initializing && (authenticated ? (
            <>
              <NavLink className={link} to="/home">{strings.layout.home}</NavLink>
              {viewer ? <>
                <Link className={link} aria-current={/^\/(titles|search)(\/|$)/i.test(location.pathname) ? 'page' : undefined}
                  to="/titles">{editorial.discover}</Link>
                <NavLink className={link} to="/library">{strings.library.nav}</NavLink>
              </> : <CatalogLinks current={current} />}
              {!searchEnabled && <Link className={link} to="/titles">{strings.layout.browse}</Link>}
            </>
          ) : !pending && (
            <>
              <NavLink className={link} to="/login">{strings.auth.signIn}</NavLink>
              <NavLink className={link} to="/register">{strings.auth.register}</NavLink>
            </>
          ))}
        </nav>}
        {reserving && <div aria-hidden="true" className="search-space ml-auto h-[calc(1.5rem+18px)] basis-full lg:w-80 lg:basis-auto" />}
        {reserving && !viewer && <span aria-hidden="true" className={link + ' invisible'}>{strings.library.nav}</span>}
        {reserving && <span aria-hidden="true" className={viewer ? 'size-11' : 'h-9 w-24'} />}
        {showSearch && <SearchBox />}
        {!initializing && authenticated && !managing && !viewer && <NavLink className={link} to="/library">{strings.library.nav}</NavLink>}
        {!initializing && (authenticated || pending) && (
          <div className={showSearch ? 'ml-auto text-metadata lg:ml-0' : 'ml-auto text-metadata'}>
            <AccountMenu avatar={viewer} isAdmin={isAdmin} pending={pending} signOut={signOut} />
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
    <div className="shell-frame admin-shell grid min-w-0 grid-cols-1 gap-5 py-5 xl:grid-cols-[200px_minmax(0,1fr)] xl:gap-7">
      <nav
        aria-label={strings.layout.administration}
        className="admin-nav flex flex-wrap gap-1 self-start rounded-panel border border-line bg-surface p-2 xl:grid"
      >
        <span className="hidden px-3 py-2 text-sm font-semibold text-text-muted xl:block">{workspace.area}</span>
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/titles"
        >
          {workspace.library}
        </NavLink>
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/franchises"
        >
          {strings.admin.franchises}
        </NavLink>
        <NavLink
          className="yuume-nav-link min-h-9 rounded-control px-3 py-2 text-metadata aria-[current=page]:bg-selected-bg"
          to="/admin/collections"
        >
          {editorial.admin}
        </NavLink>
      </nav>
      <MainRegion className="min-w-0" mainRef={mainRef}>{children}</MainRegion>
    </div>
  );
}
