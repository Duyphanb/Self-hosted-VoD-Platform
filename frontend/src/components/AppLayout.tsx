import { useCallback, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { FormExitGuardContext, type FormExitGuard } from './FormExitGuardContext';
import { AdminShell, GuestShell, HomeFooter, ShellHeader, ViewerShell } from './Shells';
import { HomeHover } from './HomeHover';
import { ResultPosition, type Position } from '../features/search/resultPosition';
import './homeShell.css';
import './studio.css';
import { useRoutePresentation } from './RoutePresentation';

export function AppLayout() {
  const { isAuthenticated, isInitializing, logout, user, generation } = useAuth();
  const [position, remember] = useState<Position>();
  const isAdmin = user?.roles.includes('ROLE_ADMIN') ?? false;
  const [hover, setHover] = useState(true);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const logoutInFlight = useRef(false);
  const formExitGuard = useRef<FormExitGuard | null>(null);
  const registerFormExitGuard = useCallback((guard: FormExitGuard) => {
    formExitGuard.current = guard;
    return () => {
      if (formExitGuard.current === guard) formExitGuard.current = null;
    };
  }, []);

  const signOut = async () => {
    if (logoutInFlight.current) {
      return;
    }
    logoutInFlight.current = true;
    try {
      if (formExitGuard.current && !await formExitGuard.current()) return;
      setIsLoggingOut(true);
      await logout();
    } catch {
      // AuthProvider persists the pending sign-out and provides its retry control.
    } finally {
      logoutInFlight.current = false;
      setIsLoggingOut(false);
    }
  };

  const { pathname } = useLocation();
  const home = /^\/home\/?$/i.test(pathname);
  const viewer = /^\/(home|titles|search|collections|franchises|library|continue-watching|account|watch)(\/|$)/i.test(pathname)
    && (isAuthenticated || isInitializing);
  const main = useRef<HTMLElement>(null);
  useRoutePresentation(main);
  // Guest and viewer pages are told apart by the route, not the session: a session that changes under an open page
  // (a restore finishing, another tab signing in or out) must not swap the shell, which would remount the page.
  const Shell = isAdmin && /^\/admin(?:\/|$)/i.test(pathname) ? AdminShell
    : /^\/(?:login|register)?\/?$/i.test(pathname) ? GuestShell : ViewerShell;

  return (
    <FormExitGuardContext.Provider value={registerFormExitGuard}>
      <HomeHover.Provider value={{ enabled: hover, toggle: () => setHover(value => !value) }}>
        <div className="min-h-screen bg-bg text-text"
          data-studio={Shell === AdminShell || undefined}
          data-viewer={viewer || undefined} data-home={home || undefined}>
          <ShellHeader
            viewer={viewer}
            authenticated={isAuthenticated}
            initializing={isInitializing}
            isAdmin={isAdmin}
            pending={isLoggingOut}
            searchEnabled={Shell === ViewerShell}
            signOut={() => void signOut()}
          />
          <ResultPosition.Provider value={{ position: position?.generation === generation ? position : undefined,
            remember }}>
            <Shell mainRef={main}><Outlet /></Shell>
          </ResultPosition.Provider>
          {viewer && isAuthenticated && <HomeFooter />}
        </div>
      </HomeHover.Provider>
    </FormExitGuardContext.Provider>
  );
}
