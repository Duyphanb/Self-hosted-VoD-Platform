import { createTestQueryClient, renderWithMemoryRouter } from '../../../test/queryClient';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { filmEpisodeId, titleJsonResponse as jsonResponse } from '../../../test/titleWireFixture';
import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../../app/AppRoutes';
import { createQueryClient } from '../../../app/queryClient';
import { AuthenticationSupersededError } from '../../../lib/api/client';
import type { AuthResponse, UserProfile } from '../../../lib/api/types';
import { AuthProvider } from '../../auth/AuthContext';
import { createAuthSession} from '../../auth/authStorage';
import { installCookieSession as writeAuthSession } from '../../../test/cookieSession';
import { movieKeys, type MovieDetail } from '../moviesApi';

const movieId = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const nextMovieId = '7334b2f1-664f-4bc1-b8f1-10de58c1d74a';
const regularUser: UserProfile = {
  id: '3fcf25c2-f096-4462-ae63-4ba4702a9078',
  email: 'viewer@example.com',
  displayName: 'Viewer',
  roles: ['ROLE_USER']
};
const admin: UserProfile = { ...regularUser, roles: ['ROLE_USER', 'ROLE_ADMIN'] };
const otherUser: UserProfile = {
  ...regularUser,
  id: 'b5f7c0f4-1d2e-4c3b-9a8f-7e6d5c4b3a21',
  email: 'other@example.com',
  displayName: 'Other viewer'
};
const fetchMock = vi.fn<typeof fetch>();
const membership = vi.fn<typeof fetch>();

describe('MovieDetailPage through AppRoutes', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    membership.mockReset().mockImplementation(async () => jsonResponse([]));
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/me/lists?titleId=') ? membership(input, init)
      : String(input).includes('/collections?') ? Promise.resolve(jsonResponse({
        items: [], totalElements: 0, page: 0, size: 20
      })) : String(input).endsWith('/similar') ? Promise.resolve(jsonResponse({ items: [] })) : fetchMock(input, init));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps focus on More when both the confirmation and its menu close before the next frame', async () => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail()));
    renderDetail();
    const more = await screen.findByRole('button', { name: new RegExp(strings.library.more) }, { timeout: 5_000 });
    // RoutePresentation makes the heading focusable on in-app navigation.
    screen.getByRole('heading', { level: 1 }).tabIndex = -1;
    fireEvent.click(more);
    const clear = screen.getByRole('button', { name: strings.library.clearTitle });
    fireEvent.click(clear);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => callbacks.push(callback));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(clear).toHaveFocus();
    fireEvent.keyDown(clear, { key: 'Escape' });
    expect(more).toHaveFocus();
    act(() => callbacks.forEach(callback => callback(0)));
    expect(more).toHaveFocus();
  });

  it('shows confirmed list membership on load and shares one query with the picker', async () => {
    const response = deferredResponse();
    membership.mockReturnValueOnce(response.promise);
    fetchMock.mockResolvedValue(jsonResponse(movieDetail()));
    renderDetail();
    const picker = await screen.findByRole('button', { name: new RegExp(strings.lists.checking) });
    expect(membership).toHaveBeenCalledTimes(1);
    expect(String(membership.mock.calls[0][0])).toBe('/api/v1/me/lists?titleId=' + movieId);
    fireEvent.click(picker);
    response.release(jsonResponse([movieId, nextMovieId].map(id => ({
      id, name: 'a', containsTitle: true, itemCount: 1
    }))));
    expect(await screen.findAllByRole('checkbox', { checked: true })).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(picker).toHaveTextContent(strings.lists.saved(2));
    expect(membership).toHaveBeenCalledTimes(1);
  });

  it('does not report an unconfirmed list state and lets the viewer retry', async () => {
    membership.mockRejectedValueOnce(new TypeError('offline'));
    fetchMock.mockResolvedValue(jsonResponse(movieDetail()));
    renderDetail();
    const picker = await screen.findByRole('button', { name: new RegExp(strings.lists.unverified) });
    fireEvent.click(picker);
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: strings.common.retry }));
    expect(await dialog.findByText(strings.lists.empty)).toBeVisible();
    expect(picker).toHaveTextContent(strings.series.lists);
    expect(membership).toHaveBeenCalledTimes(2);
  });

  it('fetches the movie with authentication and shows metadata in the agreed order', async () => {
    const movie = movieDetail();
    fetchMock.mockResolvedValue(jsonResponse(movie));
    renderDetail();

    // The first authenticated query can settle after 1s when all jsdom workers start in parallel.
    const title = await screen.findByRole('heading', { level: 1, name: movie.title }, { timeout: 5_000 });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(fieldValue(strings.catalog.releaseYear)).toHaveTextContent('2019');
    expect(fieldValue(strings.catalog.maturity)).toHaveTextContent('T16');
    expect(screen.getByText('T16', { selector: 'abbr' })).toHaveAttribute('title', strings.catalog.age16);
    expect(fieldValue(strings.catalog.genres)).toHaveTextContent('Drama');
    expect(fieldValue(strings.catalog.genres)).toHaveTextContent('Thriller');
    expect(fieldValue(strings.catalog.availability)).toHaveTextContent(strings.catalog.unavailable);
    expect(headingSection(strings.catalog.description)).toHaveTextContent(movie.description);
    expect(headingSection(strings.catalog.directors)).toHaveTextContent('Director First');
    expect(headingSection(strings.catalog.cast)).toHaveTextContent('Actor First');
    expect(headingSection(strings.catalog.cast)).toHaveTextContent('Actor Second');
    expect(headingSection(strings.catalog.cast).textContent?.indexOf('Actor First'))
      .toBeLessThan(headingSection(strings.catalog.cast).textContent?.indexOf('Actor Second') ?? -1);

    const ordered = [
      title,
      screen.getByRole('heading', { name: strings.catalog.description }),
      screen.getByText(strings.catalog.releaseYear),
      screen.getByText(strings.catalog.maturity),
      screen.getByText(strings.catalog.genres),
      screen.getByText(strings.catalog.availability),
      screen.getByRole('heading', { name: strings.catalog.directors }),
      screen.getByRole('heading', { name: strings.catalog.cast })
    ];
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index - 1].compareDocumentPosition(ordered[index]) & Node.DOCUMENT_POSITION_FOLLOWING)
        .toBeTruthy();
    }
    const [input, init] = fetchMock.mock.calls[0];
    expect(new URL(String(input), 'http://localhost').pathname).toBe(`/api/v1/titles/${movieId}`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const crumbs = screen.getByRole('navigation', { name: strings.series.breadcrumb });
    expect(within(crumbs).getByRole('link', { name: strings.viewer.movies }))
      .toHaveAttribute('href', '/titles?section=movies&type=MOVIE');
  });

  const availabilityCases = [
    ['READY', strings.catalog.ready, true],
    ['UPLOADED', strings.catalog.processing, false],
    ['QUEUED', strings.catalog.processing, false],
    ['PROCESSING', strings.catalog.processing, false],
    ['FAILED', strings.catalog.unavailable, false],
    [null, strings.catalog.unavailable, false],
    ['TRANSCODING_V2', strings.catalog.unavailable, false]
  ] as const;
  const viewers = [
    ['viewer', regularUser],
    ['admin', admin]
  ] as const;
  it.each(viewers.flatMap(([role, user]) => availabilityCases.map(([videoStatus, label, canWatch]) => ({
    role, user, videoStatus, label, canWatch
  }))))('maps $videoStatus to $label and gates Watch for $role', async ({ user, videoStatus, label, canWatch }) => {
    fetchMock.mockResolvedValue(jsonResponse({ ...movieDetail(), videoStatus }));
    renderDetail({ user });

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(fieldValue(strings.catalog.availability)).toHaveTextContent(label);
    if (user.roles.includes('ROLE_ADMIN')) {
      expect(fieldValue(strings.catalog.videoStatus)).toHaveTextContent(videoStatus === 'TRANSCODING_V2'
        ? strings.videoStatuses.UNKNOWN
        : videoStatus === null ? strings.common.none : strings.videoStatuses[videoStatus]);
    }
    if (canWatch) {
      const watch = screen.getByRole('link', { name: strings.layout.watch });
      expect(watch).toHaveAttribute('href', `/watch/${filmEpisodeId(movieId)}`);
      watch.focus();
      expect(watch).toHaveFocus();
      fireEvent.click(watch);
      // The watch page (Issue 6.7) owns this route; its own tests cover what it shows.
      expect(await screen.findByRole('region', { name: strings.player.watchTitle })).toBeInTheDocument();
    } else {
      expect(screen.queryByRole('link', { name: strings.layout.watch })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: strings.layout.watch })).not.toBeInTheDocument();
    }
  });

  it('omits empty metadata without adding a block for the tracking status', async () => {
    const { playbackProgress: _omitted, ...movie } = movieDetail({
      releaseYear: null,
      maturityRating: null,
      genres: [],
      people: [],
      libraryStatus: 'COMPLETED'
    });
    fetchMock.mockResolvedValue(jsonResponse(movie));
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: movie.title });
    for (const label of [strings.catalog.releaseYear, strings.catalog.maturity, strings.catalog.genres,
      strings.catalog.directors, strings.catalog.cast, strings.series.credits]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
    expect(screen.queryByText(strings.catalog.yourRating)).not.toBeInTheDocument();
    expect(screen.queryByText(strings.catalog.inWatchlist)).not.toBeInTheDocument();
    expect(screen.queryByText('COMPLETED')).not.toBeInTheDocument();
    expect(screen.getByRole('article').querySelectorAll('dl')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: strings.catalog.playbackProgress })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: strings.catalog.otherCredits })).not.toBeInTheDocument();
  });

  it.each([[false, 'Xem tiếp từ 12:34'], [true, 'Xem lại']] as const)(
    'uses the playable episode for the CTA when finished=%s', async (finished, label) => {
      const episodeId = filmEpisodeId(movieId);
      fetchMock.mockResolvedValue(jsonResponse(movieDetail({
        videoStatus: 'READY', playbackProgress: {episodeId, currentSeconds:754, durationSeconds:5400,
          lastPlayedAt:null, finished}
      })));
      renderDetail();
      expect(await screen.findByRole('link', {name:label})).toHaveAttribute('href', '/watch/' + episodeId);
    }
  );
  it('shows personal rating and saved progress with editable tracking status', async () => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail({
      userRating: 8.7,
      libraryStatus: 'PLANNING',
      playbackProgress: {
        episodeId: filmEpisodeId(movieId),
        currentSeconds: 754,
        durationSeconds: 5400,
        finished: false,
        lastPlayedAt: '2026-10-27T09:15:00Z'
      }
    })));
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(screen.getByRole('button', { name: /8,7 \/ 10/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(strings.library.status) }))
      .toHaveTextContent(strings.library.statuses.PLANNING);
    expect(screen.queryByText(strings.catalog.inWatchlist)).not.toBeInTheDocument();
    expect(screen.queryByText('PLANNING')).not.toBeInTheDocument();
    const progress = headingSection(strings.catalog.playbackProgress);
    expect(progress).toHaveTextContent('754');
    expect(progress).toHaveTextContent(strings.catalog.seconds(5400));
    expect(progress).toHaveTextContent(strings.catalog.inProgress);
    expect(progress).toHaveTextContent(strings.catalog.lastPlayed);
    expect(progress).toHaveTextContent(strings.common.formatDateTime('2026-10-27T09:15:00Z'));
  });

  it('keeps zero progress and completed state when optional progress fields are absent', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      ...movieDetail(),
      playbackProgress: { episodeId: filmEpisodeId(movieId), currentSeconds: 0, finished: true }
    }));
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    const progress = headingSection(strings.catalog.playbackProgress);
    expect(progress).toHaveTextContent(strings.catalog.seconds(0));
    expect(progress).toHaveTextContent(strings.catalog.completed);
    expect(progress).not.toHaveTextContent('null');
    expect(progress).not.toHaveTextContent('undefined');
    expect(progress).not.toHaveTextContent(strings.catalog.lastPlayed);
  });

  it('shows unknown maturity and credit roles without dropping the credited person', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      ...movieDetail(),
      maturityRating: 'C',
      people: [{ personId: regularUser.id, name: 'A Future Credit', role: 'WRITER' }]
    }));
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(fieldValue(strings.catalog.maturity)).toHaveTextContent(strings.common.unknown);
    expect(headingSection(strings.catalog.otherCredits)).toHaveTextContent('A Future Credit');
    expect(screen.queryByRole('heading', { name: strings.catalog.directors })).toBeNull();
    expect(screen.queryByRole('heading', { name: strings.catalog.cast })).toBeNull();
  });

  it('keeps both unknown roles for one person without duplicate-key warnings through a refetch', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const people = [
      { personId: regularUser.id, name: 'A Future Credit', role: 'WRITER' },
      { personId: regularUser.id, name: 'A Future Credit', role: 'PRODUCER' }
    ];
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...movieDetail(), people }))
      .mockResolvedValueOnce(jsonResponse({ ...movieDetail(), people: [...people].reverse() }));
    const { queryClient } = renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(within(headingSection(strings.catalog.otherCredits)).getAllByRole('listitem')).toHaveLength(2);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: movieKeys.detail(movieId) });
    });

    const credits = within(headingSection(strings.catalog.otherCredits)).getAllByRole('listitem');
    expect(credits.map((credit) => credit.textContent)).toEqual(['A Future Credit', 'A Future Credit']);
    expect(consoleError.mock.calls.filter((args) => args.some((argument) => String(argument).includes('same key')))).toHaveLength(0);
  });

  it('does not render admin information or controls for a regular user', async () => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail({ videoStatus: 'UPLOADED' })));
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('heading', { name: strings.catalog.adminSection })).not.toBeInTheDocument();
    expect(within(main).queryByText(strings.catalog.movieStatus)).not.toBeInTheDocument();
    expect(within(main).queryByText(strings.admin.slug)).not.toBeInTheDocument();
    expect(within(main).queryByText(strings.catalog.videoStatus)).not.toBeInTheDocument();
    expect(within(main).queryByRole('link', { name: strings.catalog.editTitle })).not.toBeInTheDocument();
    expect(main).not.toHaveTextContent('the-long-night');
    expect(main).not.toHaveTextContent(strings.catalogStatuses.PUBLISHED);
    expect(main).not.toHaveTextContent(strings.videoStatuses.UPLOADED);
  });

  it.each(['DRAFT', 'ARCHIVED'] as const)('shows the admin panel and visibility banner for %s', async (status) => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail({ status, videoStatus: 'FAILED' })));
    renderDetail({ user: admin });

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    const panel = headingSection(strings.catalog.adminSection);
    const toggle = within(panel).getByRole('button', { name: strings.catalog.adminSection });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(panel).queryByRole('link')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(fieldValue(strings.catalog.movieStatus)).toHaveTextContent(strings.catalogStatuses[status]);
    expect(fieldValue(strings.admin.slug)).toHaveTextContent('the-long-night');
    expect(fieldValue(strings.catalog.videoStatus)).toHaveTextContent(strings.videoStatuses.FAILED);
    expect(within(panel).getByRole('link', { name: strings.catalog.editTitle }))
      .toHaveAttribute('href', `/admin/titles/${movieId}/edit`);
    expect(screen.getByText(strings.catalog.hidden(strings.catalogStatuses[status]))).toBeInTheDocument();
  });

  it.each(['DRAFT', 'ARCHIVED'] as const)('keeps Ready availability but hides Watch for an admin viewing %s', async (status) => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail({ status, videoStatus: 'READY' })));
    renderDetail({ user: admin });

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(fieldValue(strings.catalog.availability)).toHaveTextContent(new RegExp(`^${strings.catalog.ready}$`, 'u'));
    expect(fieldValue(strings.catalog.videoStatus)).toHaveTextContent(strings.videoStatuses.READY);
    expect(screen.getByText(strings.catalog.hidden(strings.catalogStatuses[status]))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: strings.layout.watch })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: strings.layout.watch })).not.toBeInTheDocument();
  });

  it('shows a published admin movie without a visibility warning and handles no video asset', async () => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail()));
    renderDetail({ user: admin });

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(fieldValue(strings.catalog.movieStatus)).toHaveTextContent(strings.catalog.published);
    expect(fieldValue(strings.catalog.videoStatus)).toHaveTextContent(strings.common.none);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('normalizes an upper-case UUID for the request and query cache', async () => {
    fetchMock.mockResolvedValue(jsonResponse(movieDetail({ videoStatus: 'READY' })));
    const { queryClient } = renderDetail({ path: `/titles/${movieId.toUpperCase()}` });

    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(requestPaths()).toEqual([`/api/v1/titles/${movieId}`]);
    expect(queryClient.getQueryData(movieKeys.detail(movieId))).toMatchObject({ id: movieId });
    expect(queryClient.getQueryData(movieKeys.detail(movieId.toUpperCase()))).toBeUndefined();
    expect(screen.getByRole('link', { name: strings.layout.watch })).toHaveAttribute('href', `/watch/${filmEpisodeId(movieId)}`);
  });

  it.each(['not-a-uuid', '1234', `${movieId}x`, '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e2g'])(
    'shows movie not found without a request for invalid id %s', async (id) => {
      renderDetail({ path: `/titles/${id}` });

      expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.getByRole('link', { name: strings.catalog.backToTitles })).toHaveAttribute('href', '/titles');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: strings.common.retry })).not.toBeInTheDocument();
    }
  );

  it.each([
    [400, 'VALIDATION_ERROR', 'Invalid movieId'],
    [404, 'MOVIE_NOT_FOUND', strings.catalog.titleMissing]
  ] as const)('uses the same movie not-found state for HTTP %s', async (status, code, message) => {
    fetchMock.mockResolvedValue(apiError(status, code, message));
    renderDetail({ queryClient: createQueryClient() });

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: strings.catalog.backToTitles })).toHaveAttribute('href', '/titles');
    expect(screen.queryByRole('button', { name: strings.common.retry })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps missing and non-published movies indistinguishable when the API answers 404', async () => {
    fetchMock.mockResolvedValue(apiError(404, 'MOVIE_NOT_FOUND', strings.catalog.titleMissing));
    renderDetail();

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.getByRole('main')).not.toHaveTextContent('The Long Night');
    expect(screen.getByRole('main')).not.toHaveTextContent(/DRAFT|ARCHIVED|the-long-night/);
  });

  it('announces loading with one page heading while the response is pending', async () => {
    const response = deferredResponse();
    fetchMock.mockReturnValue(response.promise);
    renderDetail();

    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('status'))
      .toHaveTextContent(strings.catalog.loadingTitle));
    expect(screen.getByRole('heading', { level: 1, name: strings.catalog.details })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole('link', { name: strings.layout.watch })).not.toBeInTheDocument();
    response.release(jsonResponse(movieDetail()));
    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(screen.queryByText(strings.catalog.loadingTitle)).not.toBeInTheDocument();
  });

  it('shows other API failures with Retry and keeps focus while retrying', async () => {
    const response = deferredResponse();
    fetchMock.mockResolvedValueOnce(apiError(500, 'INTERNAL_ERROR', 'Please try again', 'detail-request'))
      .mockReturnValueOnce(response.promise);
    renderDetail();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { level: 1, name: strings.catalog.titleLoadFailed })).toBeInTheDocument();
    expect(alert).toHaveTextContent(strings.errors.byCode.INTERNAL_ERROR);
    expect(alert).toHaveTextContent('detail-request');
    const retry = screen.getByRole('button', { name: strings.common.retry });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toHaveAttribute('aria-label', strings.catalog.details);
    response.release(jsonResponse(movieDetail()));
    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute('aria-label', strings.catalog.details);
  });

  it.each([403, 429])('does not treat HTTP %s as movie not found', async (status) => {
    fetchMock.mockResolvedValue(apiError(status, 'REQUEST_REJECTED', 'Request could not be completed'));
    renderDetail();

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleLoadFailed })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: strings.common.retry })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: strings.catalog.titleMissing })).not.toBeInTheDocument();
  });

  it('handles a malformed success response as a retryable error', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...movieDetail(), people: null }));
    renderDetail();

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleLoadFailed })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: strings.common.retry })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'The Long Night' })).not.toBeInTheDocument();
  });

  it('offers Retry after a network failure and loads the movie when the connection recovers', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse(movieDetail()));
    renderDetail();

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleLoadFailed })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
    expect(await screen.findByRole('heading', { level: 1, name: 'The Long Night' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('removes cached metadata and Watch when a refetch says the movie is no longer visible', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(movieDetail({ videoStatus: 'READY' })))
      .mockResolvedValueOnce(apiError(404, 'MOVIE_NOT_FOUND', strings.catalog.titleMissing));
    const { queryClient } = renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });
    expect(screen.getByRole('link', { name: strings.layout.watch })).toBeInTheDocument();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: movieKeys.detail(movieId) });
    });

    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'The Long Night' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: strings.layout.watch })).not.toBeInTheDocument();
  });

  it('does not show the previous movie or its Watch link while another id loads', async () => {
    const response = deferredResponse();
    fetchMock.mockResolvedValueOnce(jsonResponse(movieDetail({ videoStatus: 'READY' })))
      .mockReturnValueOnce(response.promise);
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'The Long Night' });

    fireEvent.click(screen.getByRole('button', { name: 'Next movie' }));
    await waitFor(() => expect(requestPaths()).toEqual([
      `/api/v1/titles/${movieId}`, `/api/v1/titles/${nextMovieId}`
    ]));
    expect(screen.queryByRole('heading', { name: 'The Long Night' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: strings.layout.watch })).not.toBeInTheDocument();
    response.release(jsonResponse(movieDetail({ id: nextMovieId, title: 'The Next Movie' })));
    expect(await screen.findByRole('heading', { level: 1, name: 'The Next Movie' })).toBeInTheDocument();
  });

  it('renders API text literally and uses generated poster art without fetching poster URLs', async () => {
    const movie = movieDetail({
      title: '<img src=x onerror="window.__detailXss = 1">',
      description: '<script>alert(1)</script>',
      genres: ['<b>Drama</b>'],
      posterUrl: 'https://example.invalid/untrusted.jpg',
      slug: '<a href="javascript:alert(2)">slug</a>',
      people: [{ personId: regularUser.id, name: '<svg onload=alert(3)>', role: 'ACTOR' }]
    });
    fetchMock.mockResolvedValue(jsonResponse(movie));
    const { container } = renderDetail({ user: admin });

    await screen.findByRole('heading', { level: 1, name: movie.title });
    expect(headingSection(strings.catalog.description)).toHaveTextContent(movie.description);
    expect(fieldValue(strings.catalog.genres)).toHaveTextContent('<b>Drama</b>');
    expect(fieldValue(strings.admin.slug)).toHaveTextContent(movie.slug);
    expect(headingSection(strings.catalog.cast)).toHaveTextContent('<svg onload=alert(3)>');
    // The shell includes a static SVG search icon. No API text may introduce markup.
    expect(container.querySelector('img, script, main svg, svg[onload], b')).toBeNull();
    // Every link stays an ordinary same-origin http URL, so no javascript:, data: or other scheme gets in.
    expect(container.querySelectorAll('a').length).toBeGreaterThan(0);
    expect([...container.querySelectorAll('a')].every((link) => new URL(link.href).origin === window.location.origin))
      .toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((window as Window & { __detailXss?: number }).__detailXss).toBeUndefined();
  });

  it('requires sign-in before fetching a detail route and preserves the intended URL', async () => {
    renderDetail({ user: null, path: `/titles/${movieId}?source=catalog#cast` });

    expect(await screen.findByRole('heading', { level: 1, name: strings.auth.signIn })).toBeInTheDocument();
    expect(screen.getByTestId('location-state')).toHaveTextContent(`/titles/${movieId}?source=catalog#cast`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the shared refresh flow after a 401 and retries with the rotated access token', async () => {
    fetchMock.mockResolvedValueOnce(apiError(401, 'UNAUTHORIZED', 'Authentication required'))
      .mockResolvedValueOnce(jsonResponse({
        user: regularUser,
        accessToken: 'rotated-access-token',

        expiresInSeconds: 900
      }))
      .mockResolvedValueOnce(jsonResponse(movieDetail()));
    renderDetail();

    await waitFor(() => expect(requestPaths()).toHaveLength(3));
    expect(await screen.findByRole('heading', { level: 1, name: 'The Long Night' })).toBeInTheDocument();
    expect(requestPaths()).toEqual([
      `/api/v1/titles/${movieId}`, '/api/v1/auth/refresh', `/api/v1/titles/${movieId}`
    ]);
    expect(authorizationOf(2)).toBe('Bearer rotated-access-token');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('returns to sign-in when a 401 cannot be refreshed', async () => {
    fetchMock.mockResolvedValueOnce(apiError(401, 'UNAUTHORIZED', 'Authentication required'))
      .mockResolvedValueOnce(apiError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired'));
    const { redirectToLogin } = renderDetail();

    expect(await screen.findByRole('heading', { level: 1, name: strings.auth.signIn })).toBeInTheDocument();
    // The provider clears its session on refresh 401; the route guard preserves
    // this URL for sign-in without a second document-level redirect.
    expect(redirectToLogin).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'The Long Night' })).not.toBeInTheDocument();
  });

  it('recovers silently when the same user rotates their session while a response is pending', async () => {
    const response = deferredResponse();
    fetchMock.mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(jsonResponse(movieDetail()));
    const { queryClient } = renderDetail();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    persistSession(regularUser, 'rotated');
    response.release(jsonResponse(movieDetail()));
    await waitFor(() => expect(queryClient.getQueryState(movieKeys.detail(movieId))?.error)
      .toBeInstanceOf(AuthenticationSupersededError));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(strings.catalog.loadingTitle)).toBeInTheDocument();
    announceStoredSession();

    expect(await screen.findByRole('heading', { level: 1, name: 'The Long Night' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authorizationOf(1)).toBe('Bearer rotated-access-token');
  });

  it('drops a delayed private membership answer across accounts', async () => {
    const prior = deferredResponse();
    membership.mockReturnValueOnce(prior.promise);
    fetchMock.mockImplementation(async () => jsonResponse(movieDetail()));
    renderDetail();
    await screen.findByRole('button', { name: new RegExp(strings.lists.checking) });
    persistSession(otherUser, 'other');
    announceStoredSession();
    await waitFor(() => expect(membership).toHaveBeenCalledTimes(2));
    expect(membership.mock.calls[0][1]?.signal?.aborted).toBe(true);
    prior.release(jsonResponse([{ id: movieId, name: 'private', itemCount: 1, containsTitle: true }]));
    const picker = await screen.findByRole('button', { name: strings.lists.pick });
    expect(picker).not.toHaveTextContent(strings.lists.saved(1));
    fireEvent.click(picker);
    expect(await screen.findByText(strings.lists.empty)).toBeVisible();
    expect(screen.queryByText('private')).toBeNull();
  });

  it('drops an admin result and personal data when a different regular user signs in', async () => {
    const nextUserResponse = deferredResponse();
    fetchMock.mockResolvedValueOnce(jsonResponse(movieDetail({
      userRating: 5,
      libraryStatus: 'PLANNING',
      status: 'DRAFT'
    })))
      .mockReturnValueOnce(nextUserResponse.promise);
    renderDetail({ user: admin });
    await screen.findByRole('heading', { level: 2, name: strings.catalog.adminSection });

    persistSession(otherUser, 'other');
    announceStoredSession();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('heading', { name: 'The Long Night' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: strings.catalog.adminSection })).not.toBeInTheDocument();
    expect(screen.queryByText(strings.catalog.yourRating)).not.toBeInTheDocument();
    expect(screen.queryByText(strings.catalog.inWatchlist)).not.toBeInTheDocument();
    expect(screen.getByText(strings.catalog.loadingTitle)).toBeInTheDocument();

    nextUserResponse.release(apiError(404, 'MOVIE_NOT_FOUND', strings.catalog.titleMissing));
    expect(await screen.findByRole('heading', { level: 1, name: strings.catalog.titleMissing })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: strings.catalog.adminSection })).not.toBeInTheDocument();
    expect(screen.queryByText(strings.catalog.yourRating)).not.toBeInTheDocument();
    expect(screen.queryByText(strings.catalog.inWatchlist)).not.toBeInTheDocument();
    expect(authorizationOf(1)).toBe('Bearer other-access-token');
  });
});

function renderDetail({
  path = `/titles/${movieId}`,
  user = regularUser,
  queryClient = createTestQueryClient()
}: { path?: string; user?: UserProfile | null; queryClient?: QueryClient } = {}) {
  if (user) persistSession(user);
  const redirectToLogin = vi.fn();
  const view = renderWithMemoryRouter(
    <AuthProvider redirectToLogin={redirectToLogin}>
      <LocationProbe />
      <AppRoutes />
    </AuthProvider>,
    { initialEntries: [path] },
    queryClient
  );
  return { ...view, redirectToLogin };
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span className="sr-only" data-testid="location-state">{JSON.stringify(location.state)}</span>
      <button onClick={() => navigate(`/titles/${nextMovieId}`)} type="button">Next movie</button>
    </>
  );
}

function fieldValue(label: string): HTMLElement {
  const term = screen.getByText(label, { selector: 'dt' });
  const definition = term.nextElementSibling;
  if (!(definition instanceof HTMLElement) || definition.tagName !== 'DD') {
    throw new Error(`${label} has no definition`);
  }
  return definition;
}

function headingSection(name: string): HTMLElement {
  const section = screen.getByRole('heading', { name }).closest('section');
  if (!section) throw new Error(`${name} has no section`);
  return section;
}

function movieDetail(overrides: Partial<MovieDetail> = {}): MovieDetail {
  return {
    id: movieId,
    title: 'The Long Night',
    slug: 'the-long-night',
    description: 'A storm traps a crew at sea.',
    releaseYear: 2019,
    posterUrl: null,
    genres: ['Drama', 'Thriller'],
    status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null,
    videoStatus: null,
    maturityRating: 'T16',
    people: [
      { personId: '0b8f3a52-6a3e-4d0c-9a4b-3f2e1d0c9b8a', name: 'Actor First', role: 'ACTOR' },
      { personId: '1c9e4b63-7b4f-4e1d-8b5c-4a3f2e1d0c9b', name: 'Director First', role: 'DIRECTOR' },
      { personId: 'd8635ad2-7dc9-478d-8c42-2c486d030d48', name: 'Actor Second', role: 'ACTOR' }
    ],
    userRating: null,
    libraryStatus: null,
    playbackProgress: null, episode: null,
    ...overrides
  };
}

function persistSession(user: UserProfile, tokenPrefix?: string) {
  const response: AuthResponse = {
    user,
    accessToken: tokenPrefix ? `${tokenPrefix}-access-token` : 'access-token',

    expiresInSeconds: 900
  };
  writeAuthSession(createAuthSession(response), window.localStorage);
}

function announceStoredSession() {
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' })));
}

function deferredResponse() {
  let resolveResponse: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });
  return {
    promise,
    release: (response: Response) => act(() => resolveResponse(response))
  };
}

function requestPaths(): string[] {
  return fetchMock.mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
}

function authorizationOf(callIndex: number): string | null {
  return new Headers(fetchMock.mock.calls[callIndex]?.[1]?.headers).get('Authorization');
}

function apiError(status: number, code: string, message: string, requestId?: string): Response {
  return jsonResponse({ timestamp: '2026-10-28T00:00:00Z', status, code, message, requestId }, status);
}
