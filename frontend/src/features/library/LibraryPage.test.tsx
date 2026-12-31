import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../app/AppRoutes';
import { vietnameseStrings as strings } from '../../strings/vi';
import { installCookieSession } from '../../test/cookieSession';
import { renderWithMemoryRouter } from '../../test/queryClient';
import { AuthProvider } from '../auth/AuthContext';
import { AUTH_GENERATION_STORAGE_KEY, createAuthSession } from '../auth/authStorage';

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
function preview(titleId: string) {
  return Response.json({ ...title, id: titleId, expectedEpisodeCount: null, people: [], maturityRating: null,
    userRating: null, libraryStatus: 'WATCHING', completedPlayableEpisodeCount: 0,
    episode: { id, titleId, ordinal: 1, name: null, displayLabel: '1', videoStatus: 'READY', progress: null } });
}
function open(tab: string) {
  vi.stubGlobal('fetch', request);
  installCookieSession(createAuthSession({ accessToken: 'fixture', expiresInSeconds: 900,
    user: { id, displayName: 'Viewer', email: 'viewer@example.test', roles: ['ROLE_USER'] } }), localStorage);
  return renderWithMemoryRouter(<AuthProvider redirectToLogin={vi.fn()}><AppRoutes /></AuthProvider>,
    { initialEntries: ['/library?tab=' + tab] });
}

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('library routes', () => {
  it.each([
    ['lists', [], strings.lists.empty],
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

  it.each(['library', 'ratings'])('names %s links with the visible type and year for duplicate titles', async tab => {
    const rows = [2024, 2025].map((releaseYear, i) => ({
      title: { ...title, id: String(i) + id.slice(1), releaseYear },
      status: 'WATCHING', userRating: 8, watchedEpisodeCount: 0, activityAt: '2026-01-01T00:00:00Z',
      rating: 8, ratedAt: '2026-01-01T00:00:00Z'
    }));
    request.mockResolvedValueOnce(Response.json(page(rows)));
    open(tab);
    for (const row of rows) {
      const name = `${title.title} ${strings.contentTypes.MOVIE} · ${row.title.releaseYear}`;
      expect(await screen.findByRole('link', { name })).toHaveAttribute('href', '/titles/' + row.title.id);
    }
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

  it('loads the private list tab alongside the other destinations', async () => {
    request.mockResolvedValueOnce(Response.json([]));
    open('lists');
    expect(await screen.findByText(strings.lists.empty)).toBeInTheDocument();
    for (const name of Object.values(t.tabs)) expect(screen.getByRole('link', { name })).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(1);
  });

  const list = { id, name: 'Cuối tuần', containsTitle: null, itemCount: 0 };
  const labels = strings.lists;
  function failure(code: string, status = 409) {
    return Response.json({ code, status, message: 'Fixture', timestamp: '2026-01-01T00:00:00Z' }, { status });
  }

  it.each([
    ['LIST_NAME_TAKEN', labels.duplicate], ['LIST_LIMIT_REACHED', labels.limit]
  ])('keeps %s at the create input and refreshes the lists', async (code, message) => {
    request.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(failure(code))
      .mockResolvedValueOnce(Response.json([list]));
    open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'x'.repeat(101) } });
    fireEvent.click(dialog.getByText(labels.create, { selector: 'button' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(labels.invalid);
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: list.name.normalize('NFD') } });
    fireEvent.click(dialog.getByText(labels.create, { selector: 'button' }));
    expect(await dialog.findByText(message)).toBeVisible();
    expect(request.mock.calls[1][1]?.body).toBe(JSON.stringify({ name: list.name }));
    expect(request.mock.calls[2][0]).toBe('/api/v1/me/lists');
  });

  it('retains a duplicate error and typed value if the subsequent read fails', async () => {
    request.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(failure('LIST_NAME_TAKEN'))
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json([list]));
    open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: list.name } });
    fireEvent.click(dialog.getByRole('button', { name: labels.create }));
    await dialog.findByText(labels.duplicate);
    fireEvent.click(dialog.getByRole('button', { name: strings.common.retry }));
    await waitFor(() => expect(dialog.queryByText(t.failed)).not.toBeInTheDocument());
    expect(dialog.getByRole('textbox')).toHaveValue(list.name);
    expect(dialog.getByText(labels.duplicate)).toBeVisible();
  });

  it('requires a successful read before resending an uncertain create', async () => {
    request.mockResolvedValueOnce(Response.json([])).mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json([list]));
    open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: list.name } });
    const create = dialog.getByRole('button', { name: labels.create });
    fireEvent.click(create);
    await dialog.findByText(labels.unknown);
    expect(create).toBeDisabled();
    fireEvent.submit(create.closest('form')!);
    fireEvent.click(dialog.getByRole('button', { name: strings.common.retry }));
    expect(await dialog.findByRole('link')).toHaveTextContent(list.name);
    expect(request.mock.calls.map(call => call[1]?.method ?? 'GET')).toEqual(['GET', 'POST', 'GET', 'GET']);
  });

  it.each([list.name, '\uFEFF', '\uFEFFPhim hay'])('recovers lost create without another POST (%#)', async name => {
    request.mockResolvedValueOnce(Response.json([])).mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(Response.json([{ ...list, name }]));
    open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: ' ' + name.replace(' ', '\u00a0  ') + ' ' } });
    fireEvent.click(dialog.getByRole('button', { name: labels.create }));
    expect(await dialog.findByRole('link')).toHaveAttribute('href', '/library?tab=lists&list=' + id);
    expect(dialog.getByRole('button', { name: labels.create })).toBeDisabled();
    expect(request.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
  });

  it.each(['LIST_LIMIT_REACHED', 'LIST_NAME_TAKEN'])('reconciles %s on retry after a lost response', async code => {
    request.mockResolvedValueOnce(Response.json([])).mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(failure(code))
      .mockResolvedValueOnce(Response.json([list]));
    open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: list.name } });
    const create = dialog.getByRole('button', { name: labels.create });
    fireEvent.click(create);
    await dialog.findByText(labels.unknown);
    fireEvent.click(create);
    expect(await dialog.findByRole('link')).toHaveAttribute('href', '/library?tab=lists&list=' + id);
    expect(create).toBeDisabled();
  });

  it('confirms deletion and treats a repeated DELETE as done', async () => {
    request.mockResolvedValueOnce(Response.json([list])).mockResolvedValueOnce(failure('LIST_NOT_FOUND', 404))
      .mockResolvedValueOnce(Response.json([]));
    open('lists');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(t.more) }));
    fireEvent.click(screen.getByText(labels.delete));
    expect(request).toHaveBeenCalledTimes(1);
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: labels.delete });
    confirm.focus();
    fireEvent.click(confirm);
    expect(await screen.findByText(labels.empty)).toBeVisible();
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
    expect(await screen.findByText(labels.updated)).toBeVisible();
    expect(screen.getByRole('heading', { name: t.title, level: 1 })).toHaveFocus();
  });

  it('keeps the rejection visible when a title archived during removal disappears on refresh', async () => {
    const items = (visible: boolean) => Response.json({
      list: { ...list, itemCount: Number(visible) },
      items: visible ? [{ title }] : [],
      page: { page: 0, size: 24, totalElements: Number(visible), totalPages: Number(visible) }
    });
    request.mockResolvedValueOnce(items(true)).mockResolvedValueOnce(preview(id))
      .mockResolvedValueOnce(failure('TITLE_NOT_FOUND', 404))
      .mockResolvedValueOnce(items(false));
    open('lists&list=' + id);
    fireEvent.click(await screen.findByRole('button', { name: /Fixture/ }));
    const remove = screen.getByRole('button', { name: labels.remove });
    remove.focus();
    fireEvent.click(remove);
    await screen.findByText(labels.noFilms);
    expect(screen.queryByText(labels.updated)).not.toBeInTheDocument();
    expect(await screen.findByText(labels.gone)).toBeVisible();
    expect(screen.getByRole('heading', { name: t.title, level: 1 })).toHaveFocus();
  });

  it('returns to the previous 24 item page after removing the last visible row', async () => {
    const items = (total: number, page: number) => Response.json({
      list: { ...list, itemCount: total },
      items: Array.from({ length: total - page * 24 }, (_, i) => ({
        title: { ...title, id: id.slice(0, -2) + String(i).padStart(2, '0') }
      })),
      page: { page, size: 24, totalElements: total, totalPages: Math.ceil(total / 24) }
    });
    const movieId = id.slice(0, -2) + '00';
    request.mockResolvedValueOnce(items(25, 1)).mockResolvedValueOnce(preview(movieId))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(items(24, 1)).mockResolvedValueOnce(items(24, 0));
    open('lists&list=' + id + '&page=1');
    expect(await screen.findByRole('link', { name: /Fixture/ })).toHaveAttribute('href',
      '/titles/' + movieId + '?list=' + id + '&listPage=1');
    expect(screen.getByRole('link', { name: new RegExp(labels.add) })).toHaveAttribute('href',
      '/titles?list=' + id + '&listPage=1');
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole('button', { name: /Fixture/ }));
    expect(await screen.findByText(t.statuses.WATCHING)).toBeVisible();
    fireEvent.click(screen.getByText(labels.remove));
    expect(await screen.findByText(labels.range(1, 24, 24))).toBeVisible();
    expect(request.mock.calls[2][0]).toBe('/api/v1/me/lists/' + id + '/items/' + movieId);
    expect(request.mock.calls[2][1]?.method).toBe('DELETE');
    expect(request.mock.calls[4][0]).toBe('/api/v1/me/lists/' + id + '/items?page=0&size=24');
  });

  it('clears private pages and ignores an in-flight create after another tab signs out', async () => {
    let release!: (response: Response) => void;
    request.mockResolvedValueOnce(Response.json([list])).mockReturnValueOnce(new Promise(resolve => {
      release = resolve;
    }));
    const { queryClient } = open('lists');
    fireEvent.click(await screen.findByText(labels.create));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'New' } });
    fireEvent.click(dialog.getByRole('button', { name: labels.create }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const key = AUTH_GENERATION_STORAGE_KEY;
    const marker = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...marker, userId: null, generation: marker.generation + 1 }));
    fireEvent(window, new StorageEvent('storage', { key }));
    await waitFor(() => expect(screen.queryByText(list.name)).not.toBeInTheDocument());
    release(Response.json(list, { status: 201 }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(queryClient.getQueriesData({ queryKey: ['/me/lists'] })).toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('discards an older read that completes after a rename', async () => {
    let release!: (response: Response) => void;
    request.mockResolvedValueOnce(Response.json([list])).mockReturnValueOnce(new Promise(resolve => {
      release = resolve;
    })).mockResolvedValueOnce(Response.json({ ...list, name: 'New' }))
      .mockResolvedValueOnce(Response.json([{ ...list, name: 'New' }]));
    const { queryClient } = open('lists');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(t.more) }));
    const old = queryClient.refetchQueries({ queryKey: ['/me/lists'] });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText(labels.rename));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'New' } });
    fireEvent.click(dialog.getByRole('button', { name: labels.rename }));
    await screen.findByText('New');
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    release(Response.json([list]));
    await old;
    expect(screen.queryByText(list.name)).not.toBeInTheDocument();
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

  it.each([
    ['MOVIE', false], ['TV_SEASON', false], ['MOVIE', true]
  ] as const)('identifies the %s before clearing history (ambiguous year and part label: %s)', async (contentType, tie) => {
    const rows = [2024, 2025].map((releaseYear, i) => {
      const titleId = String(i) + id.slice(1);
      return {
        title: { ...title, id: titleId, contentType, slug: i ? 'second' : 'first',
          releaseYear: tie && i ? null : releaseYear, partLabel: tie && i ? '2024' : null },
        episode: { ...episode, id: String(i) + episodeId.slice(1), titleId, ordinal: 1, displayLabel: '1' },
        lastWatchedAt: '2026-01-01T00:00:00Z'
      };
    });
    request.mockResolvedValueOnce(Response.json(page(rows)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([rows[0]])));
    open('history');
    for (const row of rows) {
      const details = [strings.contentTypes[contentType], row.title.releaseYear ?? row.title.partLabel,
        contentType === 'MOVIE' ? null : 'Tập 1', tie ? row.title.slug : null].filter(Boolean).join(' · ');
      const link = await screen.findByRole('link', { name: title.title + ' ' + details });
      expect(link).toHaveAttribute('href', '/titles/' + row.title.id);
      expect(screen.getByRole('button', { name: [t.more, title.title, details].join(' · ') })).toBeEnabled();
    }
    fireEvent.click(screen.getByRole('button', { name: tie ? /second/ : /2025/ }));
    fireEvent.click(screen.getByRole('button', { name: t.clearTitle }));
    const dialog = screen.getByRole('dialog');
    const target = [title.title, strings.contentTypes[contentType], tie ? 2024 : 2025, tie ? 'second' : null];
    expect(dialog).toHaveTextContent([...target, t.titleInfo].filter(Boolean).join(' · '));
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByText(t.confirm));
    await screen.findByText(t.titleRemoved);
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/history/titles/' + rows[1].title.id);
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
    expect(screen.getByRole('link', { name: /2024/ })).toBeVisible();
  });

  it('adds the unique slug only for otherwise indistinguishable titles on this page', async () => {
    const rows = ['one', 'two', 'later'].map((slug, i) => ({
      title: { ...title, id: String(i) + id.slice(1), slug, title: i ? title.title.toLowerCase() : title.title,
        releaseYear: i === 2 ? 2025 : null },
      rating: 8, ratedAt: '2026-01-01T00:00:00Z'
    }));
    request.mockResolvedValueOnce(Response.json(page(rows)));
    open('ratings');
    for (const row of rows) {
      const part = [strings.contentTypes.MOVIE, row.title.releaseYear ?? row.title.slug].join(' · ');
      expect(await screen.findByRole('link', { name: row.title.title + ' ' + part }))
        .toHaveAttribute('href', '/titles/' + row.title.id);
      expect(screen.getByRole('button', { name: new RegExp(part) })).toBeEnabled();
    }
  });

  it('checks title actions again when adding a slug creates another visible tie', async () => {
    const rows = ['phim-a', 'phim-b', 'phim-c', 'phim-d'].map((slug, i) => {
      const titleId = String(i) + id.slice(1);
      return {
        title: { ...title, id: titleId, slug, releaseYear: 2024,
          title: i === 2 ? 'Fixture · phim-b' : 'Fixture', partLabel: i === 3 ? 'phim-b' : null },
        episode: { ...episode, id: String(i) + episodeId.slice(1), titleId, ordinal: 1, displayLabel: '1' },
        lastWatchedAt: '2026-01-01T00:00:00Z'
      };
    });
    request.mockResolvedValueOnce(Response.json(page(rows)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page(rows.filter((_, i) => i !== 1))));
    open('history');
    const triggers = await screen.findAllByRole('button', { name: new RegExp(t.more) });
    expect(new Set(triggers.map(button => button.getAttribute('aria-label'))).size).toBe(4);
    const target = 'Fixture · ' + strings.contentTypes.MOVIE + ' · 2024 · phim-b';
    expect(screen.getByRole('link', { name: 'Fixture ' + strings.contentTypes.MOVIE + ' · 2024 · phim-b' }))
      .toHaveAttribute('href', '/titles/' + rows[1].title.id);
    fireEvent.click(screen.getByRole('button', { name: t.more + ' · ' + target }));
    fireEvent.click(screen.getByRole('button', { name: t.clearTitle }));
    expect(screen.getByRole('dialog')).toHaveTextContent(target + ' · ' + t.titleInfo);
    fireEvent.click(screen.getByText(t.confirm));
    await screen.findByText(t.titleRemoved);
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/history/titles/' + rows[1].title.id);
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
  });

  it('distinguishes history actions for two episodes with identical labels and names', async () => {
    const rows = [3, 4].map((ordinal, i) => ({
      title: { ...title, contentType: 'TV_SEASON' },
      episode: { ...episode, id: String(i) + episodeId.slice(1), ordinal, displayLabel: 'SP1', name: 'Đoàn tàu' },
      lastWatchedAt: '2026-01-01T00:00:00Z'
    }));
    request.mockResolvedValueOnce(Response.json(page(rows)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([rows[0]])));
    open('history');
    for (const ordinal of [3, 4]) {
      const part = `${strings.contentTypes.TV_SEASON} · Thứ tự ${ordinal} · Tập SP1 · Đoàn tàu`;
      const link = await screen.findByRole('link', { name: title.title + ' ' + part });
      expect(link).toHaveAttribute('href', '/titles/' + id);
      expect(screen.getByRole('button', { name: [t.more, title.title, part].join(' · ') })).toBeEnabled();
    }
    fireEvent.click(screen.getByRole('button', { name: /Thứ tự 4 · Tập SP1/ }));
    fireEvent.click(screen.getByRole('button', { name: t.clearEpisode }));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      [title.title, strings.contentTypes.TV_SEASON, 'Thứ tự 4 · Tập SP1 · Đoàn tàu'].join(' · '));
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(t.confirm));
    await screen.findByText(t.episodeRemoved);
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/history/episodes/' + rows[1].episode.id);
    expect(request.mock.calls[1][1]?.method).toBe('DELETE');
    expect(screen.getByRole('link', { name: /Thứ tự 3 · Tập SP1/ })).toBeVisible();
  });

  it('identifies a movie and only offers title and account history deletion', async () => {
    request.mockResolvedValueOnce(Response.json(page([{ title, episode, lastWatchedAt: '2026-01-01T00:00:00Z' }])));
    open('history');
    expect(await within(screen.getByRole('main')).findByText(strings.contentTypes.MOVIE)).toBeInTheDocument();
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
    await screen.findByText(t.filteredEmpty);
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
      name: [t.more, title.title, strings.contentTypes.TV_SEASON, t.episode(episode.displayLabel)].join(' · ')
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
    const earlier = { ...item, episode: { ...episode, id: 'a' + id.slice(1), ordinal: 4, displayLabel: '4' } };
    request.mockResolvedValueOnce(Response.json(page([earlier, item, next])))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(page([next])));
    open('history');
    fireEvent.click((await screen.findAllByRole('button', { name: new RegExp(t.more) }))[1]);
    fireEvent.click(screen.getByRole('button', { name: t.clearTitle }));
    fireEvent.click(screen.getByText(t.confirm));
    const name = other.title + ' ' + strings.contentTypes.MOVIE;
    await waitFor(() => expect(screen.getByRole('link', { name })).toHaveFocus());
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

  it('keeps playable progress, tracking, ratings and the local activity time independent', async () => {
    const activityAt = '2026-01-01T22:05:00Z';
    const series = { ...title, contentType: 'TV_SEASON', episodeCount: 12 };
    const rows = [0, 1, 6, 12, 0].map((watchedEpisodeCount, index) => ({
      title: { ...series, id: String(index) + id.slice(1), playableEpisodeCount: index === 4 ? 0 : 12 },
      watchedEpisodeCount, activityAt, userRating: index ? 8 : null, status: 'WATCHING'
    }));
    request.mockResolvedValueOnce(Response.json(page(rows)));
    open('library');
    const articles = await screen.findAllByRole('article');
    expect(articles).toHaveLength(5);
    for (const [index, article] of articles.entries()) {
      const row = within(article);
      const watched = rows[index].watchedEpisodeCount;
      if (index < 4) {
        const bar = row.getByRole('progressbar', { name: t.episodes(watched, 12) });
        expect(bar).toHaveAttribute('value', String(watched));
        expect(bar).toHaveAttribute('max', '12');
      } else expect(row.queryByRole('progressbar')).toBeNull();
      expect(row.getByRole('button', { name: new RegExp(t.status) })).toHaveTextContent(t.statuses.WATCHING);
      expect(row.getByRole('button', { name: new RegExp(t.score) })).toHaveTextContent(index ? '8,0' : t.unrated);
      const time = article.querySelector('time');
      expect(time).toHaveAttribute('datetime', activityAt);
      expect(time).toHaveTextContent(strings.common.formatDateTime(activityAt, 'date'));
      expect(time?.querySelector('small')).toHaveTextContent(strings.common.formatDateTime(activityAt, 'time'));
    }
    expect(request).toHaveBeenCalledTimes(1);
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
    expect(await screen.findByText(t.filteredEmpty)).toBeInTheDocument();
    expect(request.mock.calls[1][0]).toBe('/api/v1/me/library?page=0&size=20&status=PAUSED&sort=recent');
  });
});
