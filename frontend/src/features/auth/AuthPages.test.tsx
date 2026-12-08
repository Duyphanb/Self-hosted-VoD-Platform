import { vietnameseStrings as strings } from '../../strings/vi';
import * as authApi from './authApi';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { AuthProvider } from './AuthContext';
import { createAuthSession} from './authStorage';
import { installCookieSession as writeAuthSession } from '../../test/cookieSession';
import type { AuthResponse, UserProfile } from '../../lib/api/types';

const user: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};

const authResponse: AuthResponse = {
  user,
  accessToken: 'access-token',

  expiresInSeconds: 900
};

describe('LoginPage', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('validates fields before sending a login request', async () => {
    renderAuthRoutes('/login');

    fireEvent.change(screen.getByLabelText(strings.auth.email), { target: { value: 'invalid' } });
    fireEvent.click(screen.getByRole('button', { name: strings.auth.signIn }));

    expect(await screen.findByText(strings.auth.invalidEmail)).toHaveAttribute('role', 'alert');
    expect(screen.getByText(strings.auth.passwordRequired)).toHaveAttribute('role', 'alert');
    expect(screen.getByLabelText(strings.auth.email)).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows loading state and redirects to a safe intended route after login', async () => {
    let resolveLogin: ((response: Response) => void) | undefined;
    fetchMock.mockReturnValue(new Promise<Response>((resolve) => {
      resolveLogin = resolve;
    }));
    renderAuthRoutes({ pathname: '/login', state: { from: '/library?tab=recent#latest' } });
    fillLoginForm();

    fireEvent.click(screen.getByRole('button', { name: strings.auth.signIn }));
    expect(await screen.findByRole('status')).toHaveTextContent(strings.auth.signInProgress);
    expect(screen.getByRole('button', { name: strings.auth.signingIn })).toBeDisabled();
    resolveLogin?.(jsonResponse(authResponse));

    expect(await screen.findByText('/library?tab=recent#latest')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/login', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'viewer@example.com', password: 'strong-password' })
    }));
  });

  it('falls back to home for an unsafe redirect and shows generic server errors', async () => {
    const error = { ...apiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password'), requestId: 'req-login-401' };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(error, 401))
      .mockResolvedValueOnce(jsonResponse(authResponse));
    const view = renderAuthRoutes({ pathname: '/login', state: { from: '//evil.example' } });
    fillLoginForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.signIn }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(strings.errors.byCode.INVALID_CREDENTIALS);
    expect(alert).toHaveTextContent(strings.common.requestIdText('req-login-401'));
    expect(alert).not.toHaveTextContent(error.message);

    view.unmount();
    renderAuthRoutes({ pathname: '/login', state: { from: '//evil.example' } });
    fillLoginForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.signIn }));
    expect(await screen.findByText('/')).toBeInTheDocument();
  });

  it('uses accessible labels and login autocomplete values', () => {
    renderAuthRoutes('/login');

    expect(screen.getByLabelText(strings.auth.email)).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText(strings.auth.password)).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByRole('link', { name: strings.auth.createAnAccount })).toHaveAttribute('href', '/register');
  });

  it.each([
    ['backslash', '/folder\\name'],
    ['protocol-relative', '//example.invalid/path'],
    ['encoded sign-in path', '/%6cogin'],
    ['external URL', 'https://example.invalid/path']
  ])('returns to the home route after login for a %s destination', async (_kind, from) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(authResponse));
    renderAuthRoutes({ pathname: '/login', state: { from } });
    fillLoginForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.signIn }));

    expect(await screen.findByText('/')).toBeInTheDocument();
  });

  it('does not label the login form as submitting during a bootstrap refresh', async () => {
    writeAuthSession({
      ...createAuthSession(authResponse),
      accessTokenExpiresAt: Date.now() + 1_000
    }, window.localStorage);
    vi.mocked(authApi.refresh).mockReset().mockReturnValue(new Promise(() => undefined));
    renderAuthRoutes('/login');

    await waitFor(() => expect(authApi.refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: strings.auth.signIn })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });
});

describe('RegisterPage', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('validates registration boundaries before sending a request', async () => {
    renderAuthRoutes('/register');
    fireEvent.change(screen.getByLabelText(strings.auth.email), { target: { value: 'viewer@example.com' } });
    fireEvent.change(screen.getByLabelText(strings.auth.displayName), { target: { value: 'V' } });
    fireEvent.change(screen.getByLabelText(strings.auth.password), { target: { value: '1234567' } });
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));

    expect(await screen.findByText(strings.auth.displayNameMinimum(2))).toBeInTheDocument();
    expect(screen.getByText(strings.auth.passwordMinimum(8))).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['  ', '\u00a0\u2007\u202f', '\u0000Viewer', 'Viewer\u009f', ' A ', '😀', ` ${'A'.repeat(100)} `])('shows inline errors for invalid name %j without HTTP', async (displayName) => {
    renderAuthRoutes('/register');
    fillRegistrationForm();
    fireEvent.change(screen.getByLabelText(strings.auth.displayName), { target: { value: displayName } });
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/tên hiển thị/iu);
    expect(screen.getByLabelText(strings.auth.displayName)).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the trimmed name that was validated, preserving internal spacing and Cf', async () => {
    fetchMock.mockResolvedValue(jsonResponse(user, 201));
    renderAuthRoutes('/register');
    fillRegistrationForm();
    fireEvent.change(screen.getByLabelText(strings.auth.displayName), { target: { value: '\u00a0 Tên  Việt\u200b\u202e\ufeff \u202f' } });
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    await screen.findByText(`${strings.auth.accountCreatedFor} viewer@example.com.`);
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/register', expect.objectContaining({
      body: JSON.stringify({ email: 'viewer@example.com', password: 'strong-password', displayName: 'Tên  Việt\u200b\u202e\ufeff' })
    }));
  });

  it('allows a padded name at the raw code-point maximum without a UTF-16 HTML cap', async () => {
    fetchMock.mockResolvedValue(jsonResponse(user, 201));
    renderAuthRoutes('/register');
    fillRegistrationForm();
    const input = screen.getByLabelText(strings.auth.displayName);
    expect(input).not.toHaveAttribute('maxlength');
    fireEvent.change(input, { target: { value: ` ${'😀'.repeat(98)} ` } });
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    await screen.findByText(`${strings.auth.accountCreatedFor} viewer@example.com.`);
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/register', expect.objectContaining({
      body: JSON.stringify({ email: 'viewer@example.com', password: 'strong-password', displayName: '😀'.repeat(98) })
    }));
  });

  it('submits displayName and reports success without creating an auth session', async () => {
    fetchMock.mockResolvedValue(jsonResponse(user, 201));
    renderAuthRoutes('/register');
    fillRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));

    await waitFor(() => expect(screen.getByRole('status'))
      .toHaveTextContent(`${strings.auth.accountCreatedFor} viewer@example.com.`));
    expect(screen.getByRole('link', { name: strings.auth.signIn })).toHaveAttribute('href', '/login');
    expect(JSON.parse(window.localStorage.getItem('vod.auth.marker.v2')!).userId).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/register', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        email: 'viewer@example.com',
        password: 'strong-password',
        displayName: 'Viewer'
      })
    }));

    fireEvent.click(screen.getByRole('button', { name: strings.auth.anotherAccount }));
    expect(screen.getByLabelText(strings.auth.email)).toHaveValue('');
    expect(screen.getByLabelText(strings.auth.displayName)).toHaveValue('');
    expect(screen.getByLabelText(strings.auth.password)).toHaveValue('');
  });

  it('maps backend validation errors and duplicate-email errors', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      ...apiError(400, 'VALIDATION_ERROR', 'Request validation failed'),
      fieldErrors: [{ field: 'displayName', message: 'must be unique for this test' }]
    }, 400));
    renderAuthRoutes('/register');
    fillRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    expect(await screen.findByText(strings.errors.invalidField(strings.errors.fieldLabels.displayName))).toHaveAttribute('role', 'alert');

    fetchMock.mockResolvedValueOnce(jsonResponse(
      apiError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists'),
      409
    ));
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    expect(await screen.findByText(strings.errors.byCode.EMAIL_ALREADY_EXISTS)).toHaveAttribute('role', 'alert');
  });

  it('shows pending state and registration autocomplete values', async () => {
    fetchMock.mockReturnValue(new Promise<Response>(() => undefined));
    renderAuthRoutes('/register');

    expect(screen.getByLabelText(strings.auth.email)).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText(strings.auth.displayName)).toHaveAttribute('autocomplete', 'name');
    expect(screen.getByLabelText(strings.auth.password)).toHaveAttribute('autocomplete', 'new-password');
    fillRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: strings.auth.createAccount }));
    expect(await screen.findByRole('status')).toHaveTextContent(strings.auth.accountCreationProgress);
    expect(screen.getByRole('button', { name: strings.auth.creatingAccount })).toBeDisabled();
  });
});

function renderAuthRoutes(initialEntry: string | { pathname: string; state?: unknown }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider redirectToLogin={vi.fn()}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="*" element={<LocationProbe />} />
          </Routes>
        </AuthProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div>{`${location.pathname}${location.search}${location.hash}`}</div>;
}

function fillLoginForm() {
  fireEvent.change(screen.getByLabelText(strings.auth.email), { target: { value: 'viewer@example.com' } });
  fireEvent.change(screen.getByLabelText(strings.auth.password), { target: { value: 'strong-password' } });
}

function fillRegistrationForm() {
  fireEvent.change(screen.getByLabelText(strings.auth.email), { target: { value: 'viewer@example.com' } });
  fireEvent.change(screen.getByLabelText(strings.auth.displayName), { target: { value: 'Viewer' } });
  fireEvent.change(screen.getByLabelText(strings.auth.password), { target: { value: 'strong-password' } });
}

function apiError(status: number, code: string, message: string) {
  return { timestamp: '2026-08-21T00:00:00Z', status, code, message };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
