import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../app/AppRoutes';
import { vietnameseStrings as strings } from '../../strings/vi';
import { installCookieSession } from '../../test/cookieSession';
import { renderWithMemoryRouter } from '../../test/queryClient';
import { AuthProvider } from '../auth/AuthContext';
import { createAuthSession } from '../auth/authStorage';

const t = strings.library;
const id = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const title = { id, title: 'Fixture', slug: 'fixture', description: '', releaseYear: null, genres: [],
  posterUrl: null, status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null, availability: 'PLAYABLE',
  episodeCount: 1, playableEpisodeCount: 1 };
const stats = {
  statusCounts: { PLANNING: 0, WATCHING: 0, COMPLETED: 0, REWATCHING: 0, PAUSED: 0, DROPPED: 0 },
  completedEpisodeCount: 0, allAvailableWatchedTitleCount: 0, topGenres: [],
  completedEpisodeDuration: { estimatedSeconds: 0, unknownEpisodeCount: 0 },
  ratings: { ratedTitleCount: 0, meanRating: null,
    distribution: Array.from({ length: 10 }, (_, i) => ({ min: i + 1, max: Math.min(i + 1.9, 10), count: 0 })) }
};
function page(items: unknown[], index = 0, total = items.length) {
  return { items, page: { page: index, size: 20, totalElements: total, totalPages: Math.ceil(total / 20) } };
}

const request = vi.fn<typeof fetch>();
function open(tab: string) {
  vi.stubGlobal('fetch', request);
  installCookieSession(createAuthSession({ accessToken: 'fixture', expiresInSeconds: 900,
    user: { id, displayName: 'Viewer', email: 'viewer@example.test', roles: ['ROLE_USER'] } }), localStorage);
  renderWithMemoryRouter(<AuthProvider redirectToLogin={vi.fn()}><AppRoutes /></AuthProvider>,
    { initialEntries: ['/library?tab=' + tab] });
}

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('library routes', () => {
  it.each([
    ['library', page([]), t.empty], ['resume', [], t.noResume], ['history', page([]), t.noHistory],
    ['ratings', page([]), t.noRatings], ['stats', stats, t.noStats]
  ] as const)('%s loads, fails, retries and shows its empty state', async (tab, data, label) => {
    let release!: (r: Response) => void;
    request.mockReturnValueOnce(new Promise(resolve => {
      release = resolve;
    }))
      .mockResolvedValueOnce(Response.json(data));
    open(tab);
    expect(await screen.findByText(t.loading)).toBeInTheDocument();
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    release(new Response(null, { status: 500 }));
    fireEvent.click(await screen.findByRole('button', { name: strings.common.retry }));
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it('requests UNTRACKED from page zero, preserves the sort and replaces the status filter', async () => {
    const row = { title, status: null, userRating: null, watchedEpisodeCount: 0, activityAt: '2026-01-01T00:00:00Z' };
    request.mockResolvedValueOnce(Response.json(page([{ ...row, status: 'PAUSED' }], 1, 21)))
      .mockResolvedValueOnce(Response.json(page([row])));
    open('library&status=PAUSED&page=1&sort=rating_desc');
    await screen.findByText(strings.common.pageOf(2, 2));
    fireEvent.click(screen.getByRole('button', { name: t.unset }));
    await waitFor(() => expect(screen.getByRole('button', { name: new RegExp(t.status) })).toHaveTextContent(t.unset));
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/library?page=0&size=20&view=UNTRACKED&sort=rating_desc');
    expect(screen.getByRole('button', { name: t.unset })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: t.tabs.library })).toHaveFocus();
  });

  it('declares six destinations without calling a missing list service', async () => {
    open('lists');
    expect(await screen.findByText(t.listsPending)).toBeInTheDocument();
    for (const name of Object.values(t.tabs)) expect(screen.getByRole('link', { name })).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  it('retries a failed rating removal then moves back from the emptied last page', async () => {
    request.mockResolvedValueOnce(Response.json(page([{ title, rating: 9, ratedAt: '2026-01-01T00:00:00Z' }], 1, 21)))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([], 1, 20)))
      .mockResolvedValueOnce(Response.json(page([{ title, rating: 7, ratedAt: '2026-01-01T00:00:00Z' }])));
    open('ratings&page=1&sort=rating_asc');
    fireEvent.click(await screen.findByRole('button', { name: /9,0/ }));
    fireEvent.click(screen.getByText(t.remove));
    expect(await screen.findByText(t.scoreFailed(9))).toBeInTheDocument();
    expect(screen.getByText(strings.common.retry)).toHaveFocus();
    fireEvent.click(screen.getByText(strings.common.retry));
    expect(await screen.findByRole('button', { name: /7,0/ })).toBeInTheDocument();
    expect(request.mock.calls[2][0]).toBe('/api/v1/titles/' + id + '/rating');
    expect(request.mock.calls[2][1]?.method).toBe('DELETE');
    expect(request.mock.calls[4][0]).toBe('/api/v1/me/ratings?page=0&size=20&sort=rating_asc');
  });

  const episodeId = '7f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
  const episode = { id: episodeId, titleId: id, displayLabel: '3', ordinal: 3,
    videoStatus: 'READY', progress: null, name: null };
  const history = page([{ title: { ...title, contentType: 'TV_SEASON' }, episode,
    lastWatchedAt: '2026-01-01T00:00:00Z' }]);

  it('identifies a movie and only offers title and account history deletion', async () => {
    request.mockResolvedValueOnce(Response.json(page([{ title, episode, lastWatchedAt: '2026-01-01T00:00:00Z' }])));
    open('history');
    expect(await screen.findByText(strings.contentTypes.MOVIE)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(t.incomplete))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.more) }));
    expect(screen.queryByText(t.clearEpisode)).not.toBeInTheDocument();
    expect(screen.getByText(t.clearTitle)).toBeInTheDocument();
  });

  it('keeps the edited UNTRACKED row focused until the next server page visit', async () => {
    const row = { title, status: null, userRating: null, watchedEpisodeCount: 0, activityAt: '2026-01-01T00:00:00Z' };
    request.mockResolvedValueOnce(Response.json(page([row])))
      .mockResolvedValueOnce(Response.json({ titleId: id, status: 'PLANNING' }))
      .mockResolvedValueOnce(Response.json(page([])));
    open('library&view=UNTRACKED');
    const control = await screen.findByRole('button', { name: new RegExp(t.status) });
    control.focus();
    fireEvent.click(control);
    fireEvent.click(screen.getByRole('menuitemradio', { name: t.statuses.PLANNING }));
    await screen.findByText(t.saved);
    expect(control).toHaveTextContent(t.statuses.PLANNING);
    expect(control).toHaveFocus();
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: t.tracked }));
    await screen.findByText(t.empty);
    expect(request.mock.calls[2][0]).toBe('/api/v1/me/library?page=0&size=20&view=TRACKED&sort=recent');
  });

  it.each([
    [t.clearEpisode, t.clearInfo, '/me/history/episodes/' + episodeId],
    [t.clearTitle, t.titleInfo, '/me/history/titles/' + id],
    [t.clear, t.allInfo, '/me/history?scope=ALL']
  ])('confirms the exact scope of %s', async (label, info, path) => {
    request.mockResolvedValueOnce(Response.json(history))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([])));
    open('history');
    if (label !== t.clear) fireEvent.click(await screen.findByRole('button', {
      name: t.more + ' · ' + title.title + ' · ' + t.episode(episode.displayLabel)
    }));
    fireEvent.click(await screen.findByRole('button', { name: label }));
    expect(screen.getByRole('dialog')).toHaveTextContent(info);
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(t.confirm));
    expect(await screen.findByText(t.noHistory)).toBeInTheDocument();
    const message = label === t.clear ? t.historyRemoved : label === t.clearTitle ? t.titleRemoved : t.episodeRemoved;
    expect(await screen.findByText(message)).toHaveAttribute('role', 'status');
    expect(request.mock.calls[1][0]).toBe('/api/v1' + path);
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
  });

  it('focuses the next surviving title when several episodes disappear together', async () => {
    const item = history.items[0] as { episode: typeof episode; title: typeof title };
    const other = { ...title, title: 'Next film', id: '8' + id.slice(1) };
    const next = { ...item, title: other, episode: { ...episode, id: '9' + id.slice(1), titleId: other.id } };
    const earlier = { ...item, episode: { ...episode, id: 'a' + id.slice(1), displayLabel: '4' } };
    request.mockResolvedValueOnce(Response.json(page([earlier, item, next])))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([next])));
    open('history');
    fireEvent.click((await screen.findAllByRole('button', { name: new RegExp(t.more) }))[1]);
    fireEvent.click(screen.getByRole('button', { name: t.clearTitle }));
    fireEvent.click(screen.getByText(t.confirm));
    await waitFor(() => expect(screen.getByRole('link', { name: other.title })).toHaveFocus());
  });

  it('uses the playable count for series and does not infer progress from history', async () => {
    const series = { ...title, contentType: 'TV_SEASON', episodeCount: 12, playableEpisodeCount: 8 };
    const row = { title: series, status: null, userRating: null, watchedEpisodeCount: 3,
      activityAt: '2026-01-01T00:00:00Z' };
    request.mockResolvedValueOnce(Response.json(page([row, { ...row, watchedEpisodeCount: 0,
      title: { ...title, id: '8' + id.slice(1) }, lastWatchedAt: row.activityAt }])));
    open('library');
    expect(await screen.findByRole('progressbar', { name: t.episodes(3, 8) })).toHaveAttribute('value', '3');
    expect(screen.getAllByRole('button', { name: new RegExp(t.more) })).toHaveLength(1);
    expect(screen.getByText(t.incomplete)).toBeVisible();
  });

  it('resets progress only, remains in the library and keeps the personal score', async () => {
    const row = { title, status: 'WATCHING', watchedEpisodeCount: 1, activityAt: '2026-01-01T00:00:00Z',
      userRating: 9 };
    request.mockResolvedValueOnce(Response.json(page([row])))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([{ ...row, watchedEpisodeCount: 0 }])));
    open('library');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(t.more) }));
    fireEvent.click(await screen.findByText(t.reset));
    expect(screen.getByRole('dialog')).toHaveTextContent(t.resetInfo);
    fireEvent.click(screen.getByText(t.confirm));
    expect(await screen.findByText(t.incomplete)).toBeInTheDocument();
    expect(screen.queryByText(t.episodes(0, 1))).not.toBeInTheDocument();
    expect(screen.queryByText(t.reset)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /9,0/ })).toBeInTheDocument();
    expect(request.mock.calls[1][0]).toBe('/api/v1/titles/' + id + '/progress');
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('keeps the draft for an explicit save retry and validates before submission', async () => {
    request.mockResolvedValueOnce(Response.json(page([{ title, rating: 9, ratedAt: '2026-01-01T00:00:00Z' }])))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ rating: 8.7 }))
      .mockResolvedValueOnce(Response.json(page([{ title, rating: 8.7, ratedAt: '2026-01-01T00:00:00Z' }])));
    open('ratings');
    fireEvent.click(await screen.findByRole('button', { name: /9,0/ }));
    const input = screen.getByRole('textbox', { name: t.edit });
    expect(input).toHaveFocus();
    expect(input).toHaveProperty('selectionEnd', 3);
    fireEvent.change(input, { target: { value: '8.55' } });
    expect(screen.getByText(t.invalid)).toBeVisible();
    const save = screen.getByRole('button', { name: t.save });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: '8,70' } });
    fireEvent.click(save);
    const retry = await screen.findByRole('button', { name: strings.common.retry });
    expect(retry).toHaveFocus();
    expect(input).toHaveValue('8,70');
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: /8,7/ })).toBeInTheDocument();
    expect(request.mock.calls[2][1]?.method).toBe('PUT');
  });

  it('shows rating-only stats and follows a status tile to a server-side filter', async () => {
    const distribution = stats.ratings.distribution.map(r => ({ ...r, count: Number(r.min === 8) }));
    request.mockResolvedValueOnce(Response.json({ ...stats, ratings: { ratedTitleCount: 1, meanRating: 8.7,
      distribution } })).mockResolvedValueOnce(Response.json(page([])));
    open('stats');
    expect(await screen.findByText('8,7')).toBeInTheDocument();
    expect(screen.getByText(t.finishedTitles)).toBeVisible();
    fireEvent.click(screen.getByText(t.table));
    expect(screen.getByRole('rowheader', { name: '8,0–8,9' })).toBeInTheDocument();
    fireEvent.click(screen.getByText(t.statuses.PAUSED));
    expect(await screen.findByText(t.empty)).toBeInTheDocument();
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/library?page=0&size=20&status=PAUSED&sort=recent');
  });
});
