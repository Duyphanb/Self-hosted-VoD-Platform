import { createTestQueryClient } from '../../test/queryClient';
import { vietnameseStrings as strings } from '../../strings/vi';
import * as authApi from './authApi';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type PropsWithChildren, type ReactNode, useState } from 'react';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthResponse, UserProfile } from '../../lib/api/types';
import { AuthProvider, useApiClient, useAuth } from './AuthContext';
import { AdminRoute, GuestRoute, ProtectedRoute } from './RouteGuards';
import { createAuthSession} from './authStorage';
import { installCookieSession as writeAuthSession } from '../../test/cookieSession';

const regularUser: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};

const authResponse: AuthResponse = {
  user: regularUser,
  accessToken: 'access-token',

  expiresInSeconds: 900
};

describe('route guards', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('redirects an unauthenticated protected route and preserves the intended path', async () => {
    renderGuardRoutes('/account?tab=security#sessions', <ProtectedRoute />);

    expect(await screen.findByTestId('login-destination')).toHaveTextContent(
      '/account?tab=security#sessions'
    );
    expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
  });

  it('renders protected content for an authenticated user', async () => {
    persistSession(authResponse);
    renderGuardRoutes('/account', <ProtectedRoute />);

    expect(await screen.findByText('Protected content')).toBeInTheDocument();
  });

  it('does not render or redirect until auth initialization finishes', async () => {
    persistSession(authResponse, Date.now() + 1_000);
    vi.mocked(authApi.refresh).mockReset().mockReturnValue(new Promise(() => undefined));
    renderGuardRoutes('/account', <ProtectedRoute />);

    expect(await screen.findByRole('status')).toHaveTextContent(strings.auth.checking);
    expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
    expect(screen.queryByTestId('login-destination')).not.toBeInTheDocument();
    await waitFor(() => expect(authApi.refresh).toHaveBeenCalledTimes(1));
  });

  it('redirects a regular user away from an admin route', async () => {
    persistSession(authResponse);
    renderGuardRoutes('/admin', <AdminRoute />);

    expect(await screen.findByText('Forbidden destination')).toBeInTheDocument();
    expect(screen.queryByText('Admin content')).not.toBeInTheDocument();
  });

  it('renders an admin route only for ROLE_ADMIN', async () => {
    persistSession({
      ...authResponse,
      user: { ...regularUser, roles: ['ROLE_USER', 'ROLE_ADMIN'] }
    });
    renderGuardRoutes('/admin', <AdminRoute />);

    expect(await screen.findByText('Admin content')).toBeInTheDocument();
  });

  it('drops the editor on a 403 even if the same session regains admin access', async () => {
    const admin: AuthResponse = { ...authResponse, user: { ...regularUser, roles: ['ROLE_ADMIN'] } };
    persistSession(admin);
    function SessionControls() {
      const client = useApiClient();
      const auth = useAuth();
      return <>
        <button onClick={() => void client.request('/admin/editor-drafts?slot=title%2Fnew', {
          authenticated: true
        }).catch(() => undefined)}>Check access</button>
        <button onClick={() => void auth.refreshTokens()}>Refresh session</button>
      </>;
    }
    render(<MemoryRouter initialEntries={['/admin']}>
      <TestProviders>
        <SessionControls />
        <Routes>
          <Route element={<AdminRoute />}>
            <Route path="/admin" element={<Counter />} />
          </Route>
        </Routes>
      </TestProviders>
    </MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Count 0' }));
    expect(screen.getByText('Count 1')).toBeVisible();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    fireEvent.click(screen.getByText('Check access'));
    expect(await screen.findByText(strings.layout.accessForbidden)).toBeVisible();
    expect(screen.queryByText('Count 1')).toBeNull();
    vi.spyOn(authApi, 'refresh').mockResolvedValueOnce(admin);
    fireEvent.click(screen.getByText('Refresh session'));
    expect(await screen.findByText('Count 0')).toBeVisible();
  });

  it('redirects an unauthenticated admin route to login', async () => {
    renderGuardRoutes('/admin', <AdminRoute />);

    expect(await screen.findByTestId('login-destination')).toHaveTextContent('/admin');
    expect(screen.queryByText('Admin content')).not.toBeInTheDocument();
  });

  it('keeps protected page state for the same user and remounts the page for a different user', async () => {
    persistSession(authResponse);
    renderGuardRoutes('/counter', <ProtectedRoute />);

    fireEvent.click(await screen.findByRole('button', { name: 'Count 0' }));
    expect(screen.getByRole('button', { name: 'Count 1' })).toBeInTheDocument();

    // Another tab's cookie rotation does not replace this tab's in-memory access token.
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByRole('button', { name: 'Count 1' })).toBeInTheDocument();

    // Another tab signs in as someone else.
    switchStoredSession({
      ...authResponse,
      user: { ...regularUser, id: 'b5f7c0f4-1d2e-4c3b-9a8f-7e6d5c4b3a21', email: 'other@example.com' },
      accessToken: 'other-access',

    });
    expect(await screen.findByRole('button', { name: 'Count 0' })).toBeInTheDocument();
  });
});

describe('GuestRoute', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders guest content for an anonymous visitor', async () => {
    renderGuestRoutes();

    expect(await screen.findByText('Landing content')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a signed-in user to the signed-in path', async () => {
    persistSession(authResponse);
    renderGuestRoutes();

    expect(await screen.findByText('Signed-in destination')).toBeInTheDocument();
    expect(screen.queryByText('Landing content')).not.toBeInTheDocument();
  });

  it('renders nothing but a status until auth initialization finishes', async () => {
    persistSession(authResponse, Date.now() + 1_000);
    vi.mocked(authApi.refresh).mockReset().mockReturnValue(new Promise(() => undefined));
    renderGuestRoutes();

    expect(await screen.findByRole('status')).toHaveTextContent(strings.auth.checking);
    await waitFor(() => expect(authApi.refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Landing content')).not.toBeInTheDocument();
    expect(screen.queryByText('Signed-in destination')).not.toBeInTheDocument();
  });
});

function renderGuestRoutes() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <TestProviders>
        <Routes>
          <Route element={<GuestRoute signedInPath="/titles" />}>
            <Route index element={<div>Landing content</div>} />
          </Route>
          <Route path="/titles" element={<div>Signed-in destination</div>} />
        </Routes>
      </TestProviders>
    </MemoryRouter>
  );
}

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)} type="button">Count {count}</button>;
}

function switchStoredSession(response: AuthResponse) {
  act(() => {
    persistSession(response);
    window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' }));
  });
}

function renderGuardRoutes(initialEntry: string, guard: ReactNode) {
  return render(
    <MemoryRouter
      initialEntries={[initialEntry]}
    >
      <TestProviders>
        <Routes>
          <Route element={guard}>
            <Route path="/account" element={<div>Protected content</div>} />
            <Route path="/admin" element={<div>Admin content</div>} />
            <Route path="/counter" element={<Counter />} />
          </Route>
          <Route path="/login" element={<LoginDestination />} />
          <Route path="/forbidden" element={<div>Forbidden destination</div>} />
        </Routes>
      </TestProviders>
    </MemoryRouter>
  );
}

function LoginDestination() {
  const location = useLocation();
  const from = (location.state as { from?: unknown } | null)?.from;
  return (
    <div data-testid="login-destination">
      Login destination {typeof from === 'string' ? from : ''}
    </div>
  );
}

function TestProviders({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => createTestQueryClient()
  );
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider redirectToLogin={vi.fn()}>{children}</AuthProvider>
    </QueryClientProvider>
  );
}

function persistSession(response: AuthResponse, accessTokenExpiresAt?: number) {
  writeAuthSession({
    ...createAuthSession(response),
    ...(accessTokenExpiresAt === undefined ? {} : { accessTokenExpiresAt })
  }, window.localStorage);
}
