import { onlineManager } from '@tanstack/react-query';
import { editorial } from '../../strings/editorial';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../app/AppRoutes';
import { vietnameseStrings as strings } from '../../strings/vi';
import { installCookieSession } from '../../test/cookieSession';
import { jsonResponse } from '../../test/http';
import { renderWithMemoryRouter } from '../../test/queryClient';
import { AuthProvider } from '../auth/AuthContext';
import { createAuthSession } from '../auth/authStorage';
import { decodeAvailability } from './homeAvailability';

const text = strings.homeAvailability;
const id = (n: number) => `6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e2${n}`;
const title = { id: id(0), title: 'Mưa', slug: 'mua', description: '', releaseYear: 2026,
  posterUrl: null, genres: ['Hài'], status: 'PUBLISHED', contentType: 'TV_SEASON', partLabel: null,
  episodeCount: 5, playableEpisodeCount: 5, availability: 'PLAYABLE' };
const episodes = ['6.5', '6', '5'].map((displayLabel, i) => ({ episodeId: id(i + 1), displayLabel }));
const update = { title, episodes, remainingEpisodeCount: 2 };
const added = { title, episodes: [], remainingEpisodeCount: 0 };

function session(n: number) {
  installCookieSession(createAuthSession({
    accessToken: 'fixture-' + n, expiresInSeconds: 900,
    user: { id: id(n), displayName: 'Viewer', email: 'viewer@example.test', roles: ['ROLE_USER'] }
  }), localStorage);
}

function home(load: (tab: string) => Promise<Response>) {
  session(8);
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/v1/home/availability?tab=') && init?.cache === 'no-store') {
      return load(url.split('=')[1]);
    }
    if (url.endsWith('/recommendations')) return Promise.resolve(jsonResponse({ seed: null, items: [] }));
    return Promise.resolve(jsonResponse([]));
  });
  vi.stubGlobal('fetch', fetcher);
  renderWithMemoryRouter(<AuthProvider><AppRoutes /></AuthProvider>, { initialEntries: ['/home'] });
  return fetcher;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('loads only the active tab and keeps keyboard focus and other rows through empty, error and retry', async () => {
  const load = vi.fn().mockResolvedValueOnce(jsonResponse({ items: [] })).mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(jsonResponse({ items: [update] })).mockResolvedValueOnce(jsonResponse({ items: [added] }));
  const fetcher = home(load);
  await screen.findByText(text.added.empty);
  const first = await screen.findByRole('tab', { selected: true });
  expect(first).toHaveTextContent(text.added.label);
  expect(load.mock.calls).toEqual([['added']]);
  fireEvent.keyDown(first, { key: 'End' });
  await screen.findByText(text.episodes.failed);
  const second = screen.getByRole('tab', { selected: true });
  expect(second).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
  await screen.findByText('+2 tập');
  expect(screen.getByRole('tabpanel')).toHaveFocus();
  expect(screen.getByText('Tập 6.5')).toHaveAttribute('href', '/watch/' + id(1));
  expect(screen.getByText('+2 tập')).toHaveAttribute('href', '/titles/' + id(0) + '#danh-sach-tap');
  fireEvent.keyDown(second, { key: 'Home' });
  await screen.findByRole('link', { name: title.title });
  expect(first).toHaveFocus();
  expect(screen.queryByText('+2 tập')).toBeNull();
  expect(load.mock.calls).toEqual([['added'], ['episodes'], ['episodes'], ['added']]);
  expect(fetcher.mock.calls.filter(([path]) => String(path).includes('/me/'))).toHaveLength(2);
});

it('ignores late results after switching tabs or replacing the session', async () => {
  let release!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => {
    release = resolve;
  });
  const load = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(jsonResponse({ items: [update] }))
    .mockResolvedValueOnce(jsonResponse({ items: [] }));
  const fetcher = home(load);
  await screen.findByText(text.added.loading);
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  const signal = fetcher.mock.calls.find(([path]) => String(path).endsWith('tab=added'))?.[1]?.signal;
  fireEvent.keyDown(await screen.findByRole('tab', { selected: true }), { key: 'ArrowLeft' });
  await screen.findByText('+2 tập');
  expect(signal?.aborted).toBe(true);
  session(9);
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'vod.auth.marker.v2' })));
  await screen.findByText(text.added.empty);
  await act(async () => release(jsonResponse({ items: [added] })));
  expect(screen.getByText(text.added.empty)).toBeVisible();
  expect(screen.queryByText(title.title)).toBeNull();
});

it('rejects mismatched tabs, hidden titles, unsafe episode links and inconsistent counts', () => {
  expect(() => decodeAvailability({ items: [update] }, 'added')).toThrow();
  for (const item of [added, { ...update, title: { ...title, status: 'DRAFT' } },
    { ...update, title: { ...title, availability: 'UNAVAILABLE' } }, { ...update, episodes: episodes.slice(1) },
    { ...update, remainingEpisodeCount: -1 }, { ...update, episodes: [...episodes, episodes[0]] },
    { ...update, episodes: [{ episodeId: '../bad', displayLabel: '7' }], remainingEpisodeCount: 0 }]) {
    expect(() => decodeAvailability({ items: [item] }, 'episodes')).toThrow();
  }
});

it('keeps the focused card through reconnect and rescues focus if the result disappears', async () => {
  let release!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => {
    release = resolve;
  });
  const load = vi.fn().mockResolvedValueOnce(jsonResponse({ items: [added] })).mockReturnValueOnce(pending)
    .mockResolvedValueOnce(jsonResponse({ items: [] })).mockRejectedValueOnce(new TypeError());
  home(load);
  const card = await screen.findByRole('link', { name: title.title });
  const panel = screen.getByRole('tabpanel');
  function reconnect() {
    act(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
  }
  card.focus();
  reconnect();
  await waitFor(() => expect(panel).toHaveAttribute('aria-busy', 'true'));
  expect(card).toHaveFocus();
  await act(async () => release(jsonResponse({ items: [added] })));
  await waitFor(() => expect(panel).toHaveAttribute('aria-busy', 'false'));
  expect(card).toHaveFocus();
  reconnect();
  await screen.findByText(text.added.empty);
  expect(panel).toHaveFocus();
  const tab = screen.getByRole('tab', { selected: true });
  tab.focus();
  reconnect();
  await screen.findByText(text.added.failed);
  expect(tab).toHaveFocus();
});

it('settles every Home row even on an offline visit and rechecks on reconnect', async () => {
  session(8);
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    if (!onlineManager.isOnline()) throw new TypeError('Offline');
    const path = String(input);
    if (path.includes('/home/availability?')) return jsonResponse({ items: [added] });
    if (path.endsWith('/recommendations')) return jsonResponse({ seed: null, items: [] });
    return jsonResponse([]);
  });
  vi.stubGlobal('fetch', fetcher);
  onlineManager.setOnline(false);
  try {
    renderWithMemoryRouter(<AuthProvider><AppRoutes /></AuthProvider>, { initialEntries: ['/home'] });
    await screen.findByRole('heading', { name: text.added.failed });
    for (const name of [editorial.heroFailed, strings.viewer.cwFailed, editorial.failed,
      strings.discovery.personalFailed]) {
      expect(screen.getByRole('heading', { name })).toBeVisible();
    }
    expect(fetcher).toHaveBeenCalledTimes(5);
    act(() => onlineManager.setOnline(true));
    await screen.findByRole('link', { name: title.title });
    await screen.findByRole('heading', { name: editorial.explore });
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: strings.common.retry }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  } finally {
    onlineManager.setOnline(true);
  }
});
