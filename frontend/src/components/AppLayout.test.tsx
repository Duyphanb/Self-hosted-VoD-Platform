import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthResponse, UserProfile } from '../lib/api/types';
import { AuthProvider } from '../features/auth/AuthContext';
import { createAuthSession} from '../features/auth/authStorage';
import { installCookieSession as writeAuthSession } from '../test/cookieSession';
import { AppLayout } from './AppLayout';

const regularUser: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};

describe('AppLayout auth navigation', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows guest links without protected or admin navigation', async () => {
    renderLayout();

    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Register' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Movies' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue watching' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('hides admin navigation from a regular authenticated user', async () => {
    persistUser(regularUser);
    renderLayout();

    fireEvent.click(await screen.findByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Movies' })).toHaveAttribute('href', '/titles');
    expect(screen.getByRole('link', { name: 'Continue watching' })).toHaveAttribute('href', '/continue-watching');
    expect(screen.queryByRole('menuitem', { name: 'Admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeEnabled();
  });

  it('shows admin navigation only to ROLE_ADMIN', async () => {
    persistUser({ ...regularUser, roles: ['ROLE_USER', 'ROLE_ADMIN'] });
    renderLayout();

    fireEvent.click(await screen.findByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: 'Admin' })).toHaveAttribute('href', '/admin/titles');
    expect(screen.getByRole('link', { name: 'Movies' })).toHaveAttribute('href', '/titles');
  });

  it('sends one cookie logout and keeps a stable disabled control while logout is pending', async () => {
    persistUser(regularUser);
    let resolveLogout: ((response: Response) => void) | undefined;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => {
      resolveLogout = resolve;
    }));
    renderLayout();

    const trigger = await screen.findByRole('button', { name: 'Account menu' });
    fireEvent.click(trigger);
    const signOut = screen.getByRole('menuitem', { name: 'Sign out' });
    fireEvent.click(signOut);
    fireEvent.click(signOut);

    const pendingControl = await screen.findByRole('button', { name: 'Signing out…' });
    expect(pendingControl).toBe(trigger);
    // aria-disabled keeps focus on the control while signing out; a click opens nothing.
    expect(pendingControl).toHaveAttribute('aria-disabled', 'true');
    expect(pendingControl).toHaveFocus();
    fireEvent.click(pendingControl);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('vod.auth.session.v1')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expectLogoutRequest(fetchMock.mock.calls[0]);

    resolveLogout?.(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument());
  });

  it('stays signed out and reports an accessible error when revocation fails', async () => {
    persistUser(regularUser);
    fetchMock.mockRejectedValue(new TypeError('network unavailable'));
    renderLayout();

    fireEvent.click(await screen.findByRole('button', { name: 'Account menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-out is not confirmed.'
    );
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem('vod.auth.session.v1')).toBeNull();
  });
});

function renderLayout() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter future={{ v7_relativeSplatPath: true, v7_startTransition: true }}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider redirectToLogin={vi.fn()}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route index element={<div>Home</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function persistUser(user: UserProfile) {
  const response: AuthResponse = {
    user,
    accessToken: 'access-token',

    expiresInSeconds: 900
  };
  writeAuthSession(createAuthSession(response), window.localStorage);
}

function expectLogoutRequest(call: [input: RequestInfo | URL, init?: RequestInit]) {
  const [input, init] = call;
  expect(input).toBe('/api/v1/auth/logout');
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('Content-Type')).toBeNull();
  expect(init?.body).toBeUndefined();
  expect(init?.credentials).toBe('same-origin');
}
