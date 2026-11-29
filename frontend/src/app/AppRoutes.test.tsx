import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthResponse, UserProfile } from '../lib/api/types';
import { FakeXhr } from '../test/fakeXhr';
import * as authApi from '../features/auth/authApi';
import { ApiRequestError } from '../lib/api/client';
import { AuthProvider } from '../features/auth/AuthContext';
import { createAuthSession} from '../features/auth/authStorage';
import { installCookieSession as writeAuthSession } from '../test/cookieSession';
import { AppRoutes } from './AppRoutes';
import { APP_ROUTER_FUTURE, APP_ROUTER_PROVIDER_FUTURE, createAppRoutes } from './AppRouter';

const regularUser: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};
const TITLE_ID = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const EPISODE_ID = '7334b2f1-664f-4bc1-b8f1-10de58c1d74a';

describe('AppRoutes guard wiring', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends a guest from /account to the login page', async () => {
    renderRoutes('/account');

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('sends a regular user from /admin to the forbidden page', async () => {
    persistUser(regularUser);
    renderRoutes('/admin');

    expect(await screen.findByRole('heading', { name: 'Access forbidden' })).toBeInTheDocument();
  });

  const adminMovieRoutes = ['/admin/titles', '/admin/titles/new', '/admin/titles/6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21/edit', '/admin/titles/6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21/video'];
  it.each(adminMovieRoutes)('rejects a regular user on the production route %s before any request', async (path) => {
    persistUser(regularUser);
    renderProductionRoutes(path);
    expect(await screen.findByRole('heading', { name: 'Access forbidden' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBe(0);
    expect(FakeXhr.instances.length).toBe(0);
  });

  it.each(adminMovieRoutes)('sends a guest from the production route %s to sign in before any request', async (path) => {
    renderProductionRoutes(path);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBe(0);
    expect(screen.getByTestId('current-location')).toHaveTextContent('/login');
    expect(FakeXhr.instances.length).toBe(0);
  });

  it('renders /admin for ROLE_ADMIN', async () => {
    persistUser({ ...regularUser, roles: ['ROLE_USER', 'ROLE_ADMIN'] });
    fetchMock.mockResolvedValue(jsonResponse({
      items: [],
      page: { page: 0, size: 20, totalElements: 0, totalPages: 0 }
    }));
    renderRoutes('/admin');

    expect(await screen.findByRole('heading', { level: 1, name: 'Movies' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New movie' })).toHaveAttribute('href', '/admin/titles/new');
  });

  it('sends a signed-in user from the landing page to the movie list', async () => {
    persistUser(regularUser);
    fetchMock.mockResolvedValue(jsonResponse({
      items: [],
      page: { page: 0, size: 20, totalElements: 0, totalPages: 0 }
    }));
    renderRoutes('/');

    expect(await screen.findByRole('heading', { level: 1, name: 'Movies' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your self-hosted video library' }))
      .not.toBeInTheDocument();
  });

  it('keeps an anonymous visitor on the landing page with sign-in and register links', async () => {
    renderRoutes('/');

    expect(await screen.findByRole('heading', { name: 'Your self-hosted video library' }))
      .toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(main).toHaveTextContent('Sign in to browse the movie library.');
    expect(main).not.toHaveTextContent(/later sprint/i);
    expect(within(main).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(within(main).getByRole('link', { name: 'Register' })).toHaveAttribute('href', '/register');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a guest from /movies to the login page without calling the API', async () => {
    renderRoutes('/movies?genre=Drama');

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['/movies?genre=Drama#top', '/titles?genre=Drama#top'],
    [`/Movies/${TITLE_ID}#details`, `/titles/${TITLE_ID}#details`],
    ['/admin/movies?status=DRAFT', '/admin/titles?status=DRAFT'],
    [`/admin/movies/${TITLE_ID}/video`, `/admin/titles/${TITLE_ID}/video`]
  ])('replaces the legacy bookmark %s', async (previous, next) => {
    persistUser(previous.startsWith('/admin/') ? { ...regularUser, roles: ['ROLE_ADMIN'] } : regularUser);
    fetchMock.mockResolvedValue(jsonResponse({ code: 'TITLE_NOT_FOUND', message: 'Title not found' }, 404));
    const { router } = renderProductionRoutes(previous);
    await waitFor(() => expect(screen.getByTestId('current-location')).toHaveTextContent(next));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('/movies'))).toBe(true);
  });

  it('resolves a V7 watch bookmark with the title API and redirects to the film episode', async () => {
    persistUser(regularUser);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === `/api/v1/titles/${TITLE_ID}`) {
        return jsonResponse({
          id: TITLE_ID, title: 'The Long Night', slug: 'the-long-night', description: 'A story.',
          releaseYear: null, posterUrl: null, genres: [], averageRating: null, status: 'PUBLISHED',
          contentType: 'MOVIE', partLabel: null, episodeCount: 1, playableEpisodeCount: 1, availability: 'PLAYABLE',
          maturityRating: null, people: [], userRating: null, inWatchlist: false,
          episode: {
            id: EPISODE_ID, titleId: TITLE_ID, ordinal: 1, displayLabel: '1',
            name: null, videoStatus: 'READY', progress: null
          }
        });
      }
      return jsonResponse({ code: 'EPISODE_NOT_FOUND', message: 'Episode not found' }, 404);
    });
    const { router } = renderProductionRoutes(`/movies/${TITLE_ID}/watch?from=bookmark#top`);
    await waitFor(() => expect(screen.getByTestId('current-location'))
      .toHaveTextContent(`/watch/${EPISODE_ID}?from=bookmark#top`));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(`/api/v1/episodes/${EPISODE_ID}/playback`);
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('/movies'))).toBe(true);
  });

  it('titles a V7 watch bookmark as Watch while its title lookup is pending', async () => {
    persistUser(regularUser);
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    renderProductionRoutes(`/movies/${TITLE_ID}/watch`);
    await waitFor(() => expect(document.title).toBe('Watch · Yuumé'));
  });

  it('renders a not-found page with navigation for an unknown route', async () => {
    renderRoutes('/no-such-page');

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return home' })).toHaveAttribute('href', '/');
  });

  it('redirects to login after logout from a protected route', async () => {
    persistUser(regularUser);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    renderProductionRoutes('/account');

    expect(await screen.findByRole('heading', { name: 'Account' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => expect(screen.getByTestId('current-location')).toHaveTextContent('/login'));
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('preserves the intended route when bootstrap refresh fails before login', async () => {
    persistUser(regularUser, Date.now() + 1_000);
    vi.mocked(authApi.refresh).mockReset().mockRejectedValueOnce(new ApiRequestError(401, null));
    fetchMock      .mockResolvedValueOnce(jsonResponse({
        user: regularUser,
        accessToken: 'new-access-token',

        expiresInSeconds: 900
      }));
    renderProductionRoutes('/account?tab=security#sessions');

    await screen.findByRole('heading', { name: 'Sign in' });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'viewer@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'strong-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(screen.getByTestId('current-location'))
      .toHaveTextContent('/account?tab=security#sessions'));
    expect(screen.getByRole('heading', { name: 'Account' })).toBeInTheDocument();
  });
});

function renderRoutes(initialEntry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter
      future={{ v7_relativeSplatPath: true, v7_startTransition: true }}
      initialEntries={[initialEntry]}
    >
      <QueryClientProvider client={queryClient}>
        <AuthProvider redirectToLogin={vi.fn()}>
          <AppRoutes />
        </AuthProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function renderProductionRoutes(initialEntry: string) {
  const router = createMemoryRouter(createAppRoutes(<LocationProbe />), {
    initialEntries: [initialEntry], future: APP_ROUTER_FUTURE
  });
  return { ...render(<RouterProvider future={APP_ROUTER_PROVIDER_FUTURE} router={router} />), router };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <span className="sr-only" data-testid="current-location">
      {`${location.pathname}${location.search}${location.hash}`}
    </span>
  );
}

function persistUser(user: UserProfile, accessTokenExpiresAt?: number) {
  const response: AuthResponse = {
    user,
    accessToken: 'access-token',

    expiresInSeconds: 900
  };
  writeAuthSession({
    ...createAuthSession(response),
    ...(accessTokenExpiresAt === undefined ? {} : { accessTokenExpiresAt })
  }, window.localStorage);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
