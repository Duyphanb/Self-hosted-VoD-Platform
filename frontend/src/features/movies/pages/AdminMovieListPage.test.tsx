import { workspace as t } from '../../../strings/adminWorkspace';
import { jsonResponse } from '../../../test/http';
import { renderWithMemoryRouter } from '../../../test/queryClient';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { titlePayloadFixture } from '../../../test/titleWireFixture';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthResponse, PageMeta, UserProfile } from '../../../lib/api/types';
import { AuthProvider } from '../../auth/AuthContext';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import { AdminRoute } from '../../auth/RouteGuards';
import { movieKeys, type MovieSummary } from '../moviesApi';
import { AdminMovieListPage } from './AdminMovieListPage';

const admin: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078', email: 'admin@example.com', displayName: 'Admin', roles: ['ROLE_USER', 'ROLE_ADMIN']
};
const fetchMock = vi.fn<typeof fetch>();

async function openActions(index: number) {
  const { title, slug } = movie(index);
  const more = await screen.findByRole('button', { name: t.actions(title, slug) });
  fireEvent.click(more);
  return more;
}

async function archive(index: number) {
  const trigger = await openActions(index);
  fireEvent.click(screen.getByRole('menuitem', { name: strings.catalog.archiveAction(movie(index).title) }));
  return trigger;
}

describe('AdminMovieListPage', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('links only a published title to its viewer page', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(3, { status: 'PUBLISHED' })]));
    renderList();

    const table = await screen.findByRole('table', { name: strings.catalog.adminCaption }, { timeout: 5_000 });

    await openActions(3);
    expect(within(table).getByRole('menuitem', { name: strings.catalog.viewAction("Movie 3") })).toHaveAttribute('href', `/titles/${movie(3).id}`);
  });

  it('requests all statuses with authentication and renders the admin table actions', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(1), movie(2, { status: 'ARCHIVED', contentType: 'MOVIE', videoStatus: 'READY' })]));
    renderList();

    const table = await screen.findByRole('table', { name: strings.catalog.adminCaption }, { timeout: 5_000 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Kho phim');
    expect(within(table).getByRole('link', { name: 'Movie 1' })).toHaveAttribute('href', `/admin/titles/${movie(1).id}/edit`);
    expect(within(table).getByRole('link', { name: strings.catalog.editAction('Movie 1') }))
      .toHaveAttribute('href', `/admin/titles/${movie(1).id}/edit`);
    const trigger = await openActions(1);
    expect(screen.queryByRole('menuitem', { name: strings.catalog.viewAction('Movie 1') })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: strings.catalog.archiveAction('Movie 1') })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: t.video })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(trigger).toHaveFocus();
    await openActions(2);
    expect(screen.getByRole('menuitem', { name: t.video })).toHaveAttribute('href', `/admin/titles/${movie(2).id}/episodes`);
    expect(screen.queryByRole('menuitem', { name: strings.catalog.viewAction('Movie 2') })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: strings.catalog.archiveAction('Movie 2') })).not.toBeInTheDocument();
    expect(table).toHaveTextContent('Drama');
    expect(table).toHaveTextContent(strings.catalog.draft);
    expect(table).toHaveTextContent(strings.catalog.archived);
    expect(table).toHaveTextContent(strings.catalog.ready);
    expect(screen.getByRole('link', { name: strings.catalog.newTitle })).toHaveAttribute('href', '/admin/titles/new');
    expect(apiQueries()).toEqual([{ page: '0', size: '20', sort: 'latest' }]);
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer access-token');
    expect(new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost').pathname).toBe('/api/v1/admin/titles');
  });

  it.each(['DRAFT', 'PUBLISHED', 'ARCHIVED'] as const)('offers Upload video for %s and preserves the list return location', async (status) => {
    fetchMock.mockResolvedValue(moviePage([movie(1, { status })]));
    const returnTo = `/admin/titles?status=${status}&sort=title&page=2&find=movie`;
    renderList({ path: returnTo });
    await openActions(1);
    const link = await screen.findByRole('menuitem', { name: strings.upload.forTitle("Movie 1") });
    expect(link).toHaveAttribute('href', `/admin/titles/${movie(1).id}/video`);
    fireEvent.click(link);
    expect(await screen.findByText('Other destination')).toBeInTheDocument();
    expect(screen.getByTestId('location-state')).toHaveTextContent(JSON.stringify({ returnTo }));
  });

  it('keeps find on the current page until IME commits and preserves it across filters, zero matches and paging', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(1, { title: 'Đường về' })],
      { totalPages: 3, totalElements: 41 }));
    renderList({ path: '/admin/titles?page=2' });
    await screen.findByRole('table');
    const search = screen.getByRole('searchbox');
    fireEvent.compositionStart(search);
    fireEvent.change(search, { target: { value: 'duow' } });
    expect(currentLocation()).toBe('/admin/titles?page=2');
    expect(screen.getByText('Đường về')).toBeVisible();
    fireEvent.change(search, { target: { value: 'duong' } });
    fireEvent.compositionEnd(search);
    await waitFor(() => expect(currentLocation()).toBe('/admin/titles?page=2&find=duong'));
    expect(screen.getByText(t.matches(1, 1))).toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'xyz' } });
    expect(screen.getByText(t.matches(0, 1))).toBeInTheDocument();
    expect(screen.getByText(t.noMatches)).toBeInTheDocument();
    expect(apiQueries()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: strings.common.next }));
    await screen.findByText(t.noMatches);
    expect(currentLocation()).toBe('/admin/titles?page=3&find=xyz');
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.draft }));
    await screen.findByText(t.noMatches);
    expect(currentLocation()).toBe('/admin/titles?status=DRAFT&find=xyz');
    fireEvent.change(screen.getByLabelText(strings.catalog.sort), { target: { value: 'title' } });
    await screen.findByText(t.noMatches);
    expect(currentLocation()).toBe('/admin/titles?status=DRAFT&sort=title&find=xyz');
    fireEvent.click(screen.getByRole('button', { name: t.clear }));
    expect(search).toHaveFocus();
    expect(currentLocation()).toBe('/admin/titles?status=DRAFT&sort=title');
    fireEvent.change(search, { target: { value: '2020' } });
    expect(screen.getByRole('table')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.reset }));
    await screen.findByRole('table');
    expect(currentLocation()).toBe('/admin/titles');
    expect(search).toHaveValue('');
    expect(apiQueries().every(query => !('find' in query))).toBe(true);
  });

  it('offers no stale actions on the previous page while awaiting the new page or after authorization loss', async () => {
    const pending = deferredResponse();
    fetchMock.mockResolvedValueOnce(moviePage([movie(1)], { totalPages: 2, totalElements: 21 }))
      .mockImplementation(() => pending.promise);
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: strings.common.next }));
    await screen.findByText(strings.common.loadingNextPage);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.actions('Movie 1', 'movie-1') })).not.toBeInTheDocument();
    pending.release(apiError(403, 'FORBIDDEN'));
    await screen.findByRole('heading', { name: strings.layout.accessForbidden });
    expect(screen.queryByText('movie-1')).not.toBeInTheDocument();
  });

  it('restores status/sort/page and resets the page when status changes', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(1)], { page: 2, totalPages: 4, totalElements: 65 }));
    renderList({ path: '/admin/titles?status=ARCHIVED&sort=title&page=3' });
    await screen.findByRole('table');
    expect(apiQueries()[0]).toEqual({ status: 'ARCHIVED', page: '2', size: '20', sort: 'title' });
    const filters = screen.getByRole('group', { name: strings.catalog.movieStatus });
    expect(within(filters).getByRole('button', { name: strings.catalog.archived })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(strings.catalog.sort)).toHaveValue('title');
    fireEvent.click(within(filters).getByRole('button', { name: strings.catalog.draft }));
    await waitFor(() => expect(currentLocation()).toBe('/admin/titles?status=DRAFT&sort=title'));
    await waitFor(() => expect(apiQueries().slice(-1)[0]).toEqual({ status: 'DRAFT', page: '0', size: '20', sort: 'title' }));
  });

  it('paginates with API zero-based pages, keeps filters, and focuses the heading', async () => {
    fetchMock.mockImplementation(async (input) => {
      const page = Number(new URL(String(input), 'http://localhost').searchParams.get('page'));
      return moviePage([movie(page + 1)], { page, totalPages: 3, totalElements: 41 });
    });
    renderList({ path: '/admin/titles?status=PUBLISHED' });
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: strings.common.next }));
    await waitFor(() => expect(apiQueries().slice(-1)[0]?.page).toBe('1'));
    expect(currentLocation()).toBe('/admin/titles?status=PUBLISHED&page=2');
    expect(screen.getByRole('heading', { level: 1, name: 'Kho phim' })).toHaveFocus();
    expect(await screen.findByRole('link', { name: 'Movie 2' })).toBeInTheDocument();
  });

  it('offers the last valid page instead of silently showing a different page', async () => {
    fetchMock.mockImplementation(async (input) => {
      const page = Number(new URL(String(input), 'http://localhost').searchParams.get('page'));
      return moviePage(page === 8 ? [] : [movie(3)], { page, totalPages: 3, totalElements: 41 });
    });
    renderList({ path: '/admin/titles?sort=title&page=9&find=movie-3' });
    await screen.findByRole('heading', { name: strings.common.pageMissing });
    fireEvent.click(screen.getByRole('button', { name: strings.common.lastPage }));
    expect(await screen.findByRole('link', { name: 'Movie 3' })).toBeInTheDocument();
    expect(currentLocation()).toBe('/admin/titles?page=3&sort=title&find=movie-3');
  });

  it('handles empty catalogs and clears an empty status filter', async () => {
    fetchMock.mockImplementation(async () => moviePage([]));
    renderList({ path: '/admin/titles?status=DRAFT&sort=title' });
    await screen.findByRole('heading', { name: strings.catalog.noStatusMatches });
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.showAll }));
    expect(await screen.findByRole('heading', { name: strings.catalog.noTitles })).toBeInTheDocument();
    expect(currentLocation()).toBe('/admin/titles?sort=title');
    expect(screen.getByRole('link', { name: strings.catalog.newTitle })).toBeInTheDocument();
  });

  it('clears only a filter named by HTTP 400', async () => {
    fetchMock.mockImplementation(async (input) => new URL(String(input), 'http://localhost').searchParams.has('status')
      ? apiError(400, 'VALIDATION_ERROR', [{ field: 'status', message: 'Invalid status' }])
      : moviePage([movie(1)]));
    renderList({ path: '/admin/titles?status=DRAFT&sort=title&page=3&find=2020' });
    await screen.findByRole('table');
    expect(currentLocation()).toBe('/admin/titles?sort=title&find=2020');
    expect(apiQueries()).toEqual([
      { status: 'DRAFT', sort: 'title', page: '2', size: '20' }, { sort: 'title', page: '0', size: '20' }
    ]);
  });

  it('shows a forbidden state when the server denies the admin list', async () => {
    fetchMock.mockImplementation(async () => apiError(403, 'FORBIDDEN'));
    renderList();
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('retries other failures and retains keyboard focus on the page heading', async () => {
    fetchMock.mockResolvedValueOnce(apiError(500, 'INTERNAL_ERROR')).mockResolvedValueOnce(moviePage([movie(1)]));
    renderList();
    await screen.findByRole('heading', { name: strings.catalog.titlesLoadFailed });
    fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Kho phim' })).toHaveFocus();
  });

  it('does not display stale rows when the status filter changes', async () => {
    const held = deferredResponse();
    fetchMock.mockResolvedValueOnce(moviePage([movie(1)])).mockReturnValueOnce(held.promise);
    renderList();
    await screen.findByRole('link', { name: 'Movie 1' });
    fireEvent.click(screen.getByRole('button', { name: strings.catalog.published }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('link', { name: 'Movie 1' })).not.toBeInTheDocument();
    expect(screen.getByText(strings.catalog.loadingAdminTitles)).toBeInTheDocument();
    held.release(moviePage([movie(2)]));
    expect(await screen.findByRole('link', { name: 'Movie 2' })).toBeInTheDocument();
  });

  it('consumes form success feedback so later navigation does not replay it', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(1)], { totalPages: 2, totalElements: 21 }));
    renderList({ state: { message: strings.catalog.created } });
    await screen.findByRole('table');
    expect(await screen.findByText(strings.catalog.created)).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { level: 1, name: 'Kho phim' })).toHaveFocus();
    await waitFor(() => expect(screen.getByTestId('location-state')).toHaveTextContent('null'));
    fireEvent.click(screen.getByRole('button', { name: strings.common.next }));
    await waitFor(() => expect(currentLocation()).toContain('page=2'));
    expect(screen.queryByText(strings.catalog.created)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'History back' }));
    await waitFor(() => expect(currentLocation()).toBe('/admin/titles'));
    expect(screen.queryByText(strings.catalog.created)).not.toBeInTheDocument();
  });

  it('opens archive on Cancel, traps Tab, supports Escape and restores trigger focus', async () => {
    fetchMock.mockImplementation(async () => moviePage([movie(1)]));
    renderList();
    const trigger = await archive(1);
    const dialog = screen.getByRole('dialog', { name: strings.catalog.archiveTitle("Movie 1") });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription(/movie-1 · 2020/);
    const cancel = within(dialog).getByRole('button', { name: strings.common.cancel });
    const confirm = within(dialog).getByRole('button', { name: strings.catalog.archive });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps document-level focus and Escape inside archive after a backdrop or outside-focus attempt', async () => {
    fetchMock.mockResolvedValue(moviePage([movie(1)]));
    renderList();
    const trigger = await archive(1);
    const dialog = screen.getByRole('dialog');
    const cancel = within(dialog).getByRole('button', { name: strings.common.cancel });
    const confirm = within(dialog).getByRole('button', { name: strings.catalog.archive });
    const outside = screen.getByRole('button', { name: 'History back' });
    expect(outside).toHaveAttribute('inert');
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    outside.focus();
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(outside).not.toHaveAttribute('inert');
    expect(trigger).toHaveFocus();
  });

  it('cannot replace an open or pending archive target with a different movie', async () => {
    const held = deferredResponse();
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'DELETE' ? held.promise : moviePage([movie(1), movie(2)]));
    renderList();
    await archive(1);
    await archive(2);
    expect(screen.getByRole('dialog')).toHaveAccessibleName(strings.catalog.archiveTitle("Movie 1"));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    await archive(2);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toHaveAccessibleName(strings.catalog.archiveTitle("Movie 1"));
    const deletes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(new URL(String(deletes[0][0]), 'http://localhost').pathname).toBe(`/api/v1/admin/titles/${movie(1).id}`);
    held.release(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps an initially empty status region mounted and re-announces repeated archive feedback', async () => {
    const held = deferredResponse();
    const archived = new Set<string>();
    let initial = true;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'DELETE') {
        archived.add(String(input).split('/').pop() ?? '');
        return new Response(null, { status: 204 });
      }
      if (initial) {
        initial = false;
        return held.promise;
      }
      return moviePage([movie(1), movie(2)].map((entry) => archived.has(entry.id) ? { ...entry, status: 'ARCHIVED' as const } : entry));
    });
    renderList();
    const region = await screen.findByRole('status', { name: strings.catalog.adminUpdates });
    expect(region).toBeEmptyDOMElement();
    held.release(moviePage([movie(1), movie(2)]));
    await archive(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    await waitFor(() => expect(region).toHaveTextContent(strings.catalog.archived));
    expect(screen.getByRole('status', { name: strings.catalog.adminUpdates })).toBe(region);
    const updates: string[] = [];
    const observer = new MutationObserver(() => updates.push(region.textContent ?? ''));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    try {
      await archive(2);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
      await waitFor(() => expect(updates).toContain(''));
      await waitFor(() => expect(updates).toContain(strings.catalog.archived));
    } finally { observer.disconnect(); }
  });

  it.each([strings.catalog.newTitle, strings.catalog.editAction("Movie 1"), 'Movie 1'])(
    'carries the current filtered list URL through %s navigation', async (label) => {
      fetchMock.mockResolvedValue(moviePage([movie(1)], { page: 1, totalPages: 3, totalElements: 41 }));
      const path = '/admin/titles?status=PUBLISHED&page=2&sort=title&find=movie';
      renderList({ path });
      fireEvent.click(await screen.findByRole('link', { name: label }));
      expect(screen.getByTestId('location-state')).toHaveTextContent(JSON.stringify({ returnTo: path }));
    }
  );

  it('archives once during a double submit, refreshes all movie queries and focuses the heading', async () => {
    const held = deferredResponse();
    let archived = false;
    fetchMock.mockImplementation(async (_input, init) => {
      if (init?.method === 'DELETE') {
        archived = true;
        return held.promise;
      }
      return moviePage([movie(1, { status: archived ? 'ARCHIVED' : 'DRAFT' })]);
    });
    const { queryClient } = renderList();
    queryClient.setQueryData(movieKeys.detail(movie(1).id), { title: 'Cached detail' });
    await archive(1);
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: strings.common.cancel })).toBeDisabled();
    expect(screen.getByRole('dialog')).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('dialog')).toHaveFocus();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
    held.release(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('status', { name: strings.catalog.adminUpdates })).toHaveTextContent(strings.catalog.archived));
    await waitFor(() => expect(screen.getByRole('table')).toHaveTextContent(strings.catalog.archived));
    expect(queryClient.getQueryState(movieKeys.detail(movie(1).id))).toBeUndefined();
    expect(screen.getByRole('heading', { level: 1, name: 'Kho phim' })).toHaveFocus();
    await openActions(1);
    expect(screen.queryByRole('menuitem', { name: strings.catalog.archiveAction('Movie 1') })).not.toBeInTheDocument();
  });

  it('allows a retry after a definite archive rejection', async () => {
    let deletes = 0;
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'DELETE'
      ? ++deletes === 1 ? apiError(400, 'VALIDATION_ERROR') : new Response(null, { status: 204 })
      : moviePage([movie(1)]));
    renderList();
    await archive(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(strings.catalog.archiveFailed);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true });
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive })).toHaveFocus();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deletes).toBe(2);
  });

  it('refreshes a missing movie after archive 404 and announces that it no longer exists', async () => {
    let missing = false;
    fetchMock.mockImplementation(async (_input, init) => {
      if (init?.method === 'DELETE') {
        missing = true;
        return apiError(404, 'MOVIE_NOT_FOUND');
      }
      return moviePage(missing ? [] : [movie(1)]);
    });
    renderList();
    await archive(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    expect(await screen.findByText(strings.catalog.titleGone)).toHaveAttribute('role', 'status');
    expect(await screen.findByRole('heading', { name: strings.catalog.noTitles })).toBeInTheDocument();
  });

  it('shows Forbidden when archive authorization is denied by the API', async () => {
    fetchMock.mockImplementation(async (_input, init) => init?.method === 'DELETE' ? apiError(403, 'FORBIDDEN') : moviePage([movie(1)]));
    renderList();
    await archive(1);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.catalog.archive }));
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('redirects a regular user before requesting admin data', async () => {
    renderList({ user: { ...admin, roles: ['ROLE_USER'] } });
    expect(await screen.findByText('Forbidden destination')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function renderList({ path = '/admin/titles', state = null, user = admin }: { path?: string; state?: unknown; user?: UserProfile } = {}) {
  const response: AuthResponse = { user, accessToken: 'access-token', expiresInSeconds: 900 };
  writeAuthSession(createAuthSession(response), window.localStorage);
  return renderWithMemoryRouter(
    <AuthProvider redirectToLogin={vi.fn()}>
      <LocationProbe />
      <Routes>
        <Route element={<AdminRoute />}><Route path="/admin/titles" element={<AdminMovieListPage />} /></Route>
        <Route path="/forbidden" element={<p>Forbidden destination</p>} />
        <Route path="*" element={<p>Other destination</p>} />
      </Routes>
    </AuthProvider>,
    { initialEntries: state ? [{ pathname: '/admin/titles', state }] : [path] }
  );
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return <><span data-testid="location">{location.pathname}{location.search}</span><span data-testid="location-state">{JSON.stringify(location.state)}</span><button onClick={() => navigate(-1)} type="button">History back</button></>;
}
function currentLocation() {
  return screen.getByTestId('location').textContent;
}
function apiQueries() {
  return fetchMock.mock.calls.map(([input]) => Object.fromEntries(new URL(String(input), 'http://localhost').searchParams));
}
function deferredResponse() {
  let resolveResponse: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });
  return { promise, release: (response: Response) => act(() => resolveResponse(response)) };
}
function movie(index: number, overrides: Partial<MovieSummary> = {}): MovieSummary {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    title: `Movie ${index}`,
    slug: `movie-${index}`,
    description: `Description ${index}`,
    releaseYear: 2020,
    posterUrl: null,
    genres: ['Drama'], version: '9',
    status: 'DRAFT',
    contentType: 'MOVIE',
    partLabel: null,
    videoStatus: null,
    ...overrides
  };
}
function moviePage(items: MovieSummary[], page: Partial<PageMeta> = {}) {
  return jsonResponse({
    items: items.map(titlePayloadFixture),
    page: { page: 0, size: 20, totalElements: items.length, totalPages: items.length ? 1 : 0, ...page }
  });
}
function apiError(status: number, code: string, fieldErrors?: Array<{ field: string; message: string }>) {
  return jsonResponse({
    timestamp: '2026-10-28T00:00:00Z', status, code, message: 'Request could not be completed', fieldErrors
  }, status);
}
