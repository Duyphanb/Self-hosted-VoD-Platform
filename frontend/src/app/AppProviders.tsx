import { vietnameseStrings as strings } from '../strings/vi';
import { QueryClientProvider } from '@tanstack/react-query';
import { type PropsWithChildren, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AuthProvider } from '../features/auth/AuthContext';
import { createQueryClient } from './queryClient';

const queryClient = createQueryClient();

export function AppProviders({ children }: PropsWithChildren) {
  const location = useLocation();
  const navigate = useNavigate();
  const redirectToLogin = useCallback(() => {
    if (location.pathname.toLowerCase() === '/login') {
      return;
    }
    navigate('/login', {
      replace: true,
      state: { from: `${location.pathname}${location.search}${location.hash}` }
    });
  }, [location.hash, location.pathname, location.search, navigate]);

  return (
    <QueryClientProvider client={queryClient}>
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-control focus:bg-surface focus:p-3"
        href="#main-content"
        onClick={event => {
          const main = document.getElementById('main-content');
          if (main) {
            event.preventDefault();
            main.focus();
          }
        }}
      >
        {strings.layout.skip}
      </a>
      <AuthProvider redirectToLogin={redirectToLogin}>{children}</AuthProvider>
    </QueryClientProvider>
  );
}
