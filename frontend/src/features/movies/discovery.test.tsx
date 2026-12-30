import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../app/AppRoutes';
import { vietnameseStrings as strings } from '../../strings/vi';
import { installCookieSession } from '../../test/cookieSession';
import { jsonResponse } from '../../test/http';
import { renderWithMemoryRouter } from '../../test/queryClient';
import { AuthProvider } from '../auth/AuthContext';
import { createAuthSession } from '../auth/authStorage';
import { decodeShelf } from './discovery';

const id = (n: number) => `6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e2${n}`;
const seed = { titleId: id(0), displayTitle: 'Mưa', reason: 'RATED' };
function card(n: number, next = false) {
  return {
    kind: next ? 'NEXT_PART' : 'SIMILAR',
    title: { id: id(n), title: 'Phim ' + n, slug: 'film-' + n, description: '', releaseYear: 2026,
      posterUrl: null, genres: ['Hài'], status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null,
      episodeCount: 1, playableEpisodeCount: 1, availability: 'PLAYABLE' },
    reasons: next ? { genres: [], people: [] } : { genres: ['Hài'], people: ['An'] }
  };
}

function session(n: number) {
  installCookieSession(createAuthSession({
    accessToken: 'fixture-' + n, expiresInSeconds: 900,
    user: { id: id(n), displayName: 'Viewer', email: 'viewer@example.test', roles: ['ROLE_USER'] }
  }), localStorage);
}

function home(recommend: () => Promise<Response>) {
  session(8);
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/v1/me/recommendations' && init?.cache === 'no-store') return recommend();
    if (String(input).includes('/home/availability?')) return Promise.resolve(jsonResponse({ items: [] }));
    return Promise.resolve(jsonResponse([]));
  });
  vi.stubGlobal('fetch', fetcher);
  const view = renderWithMemoryRouter(<AuthProvider><AppRoutes /></AuthProvider>, { initialEntries: ['/home'] });
  return { ...view, fetcher };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('suppresses missing seeds and short rows and rejects unavailable or malformed cards', () => {
  const items = [card(3), card(1), card(2)];
  expect(decodeShelf({ seed: null, items }, true).cards).toEqual([]);
  expect(decodeShelf({ seed, items: items.slice(1) }, true).cards).toEqual([]);
  expect(decodeShelf({ items: [] }, false).cards).toEqual([]);
  items[0].title.availability = 'UNAVAILABLE';
  expect(() => decodeShelf({ items }, false)).toThrow();
  expect(() => decodeShelf({ items: [{ ...card(1), reasons: {} }] }, false)).toThrow();
});

it('drops a withdrawn seed and reapplies the shelf threshold after a member loses visibility', () => {
  const items = [card(1), card(2), card(3)];
  expect(decodeShelf({ seed, items }, true, new Set([id(0)]))).toEqual({ cards: [] });
  expect(decodeShelf({ seed, items }, true, new Set([id(2)]))).toEqual({ cards: [] });
  const remaining = decodeShelf({ seed, items: [card(4, true), ...items] }, true, new Set([id(1), id(2)]));
  expect(remaining.cards.map(item => item.movie.id)).toEqual([id(4), id(3)]);
});

it('retries only recommendations and preserves the server order, reasons and keyboard targets', async () => {
  const recommend = vi.fn().mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(jsonResponse({ seed, items: [card(3), card(1), card(2)] }));
  const { fetcher, queryClient } = home(recommend);
  await screen.findByText(strings.discovery.personalFailed);
  expect(screen.queryByRole('region', { name: strings.viewer.watching })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
  await screen.findByRole('heading', { name: 'Vì bạn đánh giá cao Mưa' });
  const links = screen.getAllByRole('link', { name: /^Phim \d$/ });
  expect(links.map(link => link.getAttribute('href'))).toEqual([3, 1, 2].map(n => '/titles/' + id(n)));
  expect(screen.getAllByText(/Hài.*An/)).toHaveLength(3);
  fireEvent.keyDown(links[0], { key: 'End' });
  expect(links[2]).toHaveFocus();
  expect(fireEvent.keyDown(links[2], { key: 'Home', ctrlKey: true })).toBe(true);
  expect(links[2]).toHaveFocus();
  expect(fetcher).toHaveBeenCalledTimes(6);
  for (const path of ['/api/v1/home/hero', '/api/v1/home/collections']) {
    expect(fetcher.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
  }
  expect(JSON.stringify(queryClient.getQueriesData({}))).not.toContain('Mưa');
});

it('drops an old caller response even when transport ignores cancellation', async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => {
    release = resolve;
  });
  const recommend = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(jsonResponse({
    seed: { ...seed, reason: 'WATCHED', displayTitle: 'Nắng' }, items: [card(4, true)]
  }));
  const { fetcher } = home(recommend);
  await waitFor(() => expect(recommend).toHaveBeenCalledOnce());
  const signal = fetcher.mock.calls.find(([url]) => String(url).endsWith('/recommendations'))?.[1]?.signal;
  session(9);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' })));
  await screen.findByText('Vì bạn đã xem Nắng');
  expect(signal?.aborted).toBe(true);
  await act(async () => release(jsonResponse({ seed, items: [card(1, true)] })));
  expect(screen.queryByText(/Mưa/)).toBeNull();
  expect(screen.getByText('Phần tiếp theo')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Phim 4' })).toBeVisible();
});

it('clears a visible seed immediately on logout', async () => {
  home(async () => jsonResponse({ seed, items: [card(1, true)] }));
  await screen.findByText('Vì bạn đánh giá cao Mưa');
  fireEvent.click(screen.getByRole('button', { name: new RegExp(strings.layout.accountMenu) }));
  fireEvent.click(screen.getByRole('menuitem', { name: strings.auth.signOut }));
  await waitFor(() => expect(screen.queryByText(/Mưa/)).toBeNull());
  expect(screen.queryByRole('link', { name: 'Phim 1' })).toBeNull();
});

it('restores focus to main when a retry removes the row', async () => {
  home(vi.fn().mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(jsonResponse({ seed: null, items: [] })));
  fireEvent.click(await screen.findByRole('button', { name: strings.common.retry }));
  await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
  expect(screen.queryByText(strings.discovery.personalFailed)).toBeNull();
});
