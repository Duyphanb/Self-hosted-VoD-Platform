import { QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient, AuthenticationSupersededError } from '../../lib/api/client';
import { createTestQueryClient } from '../../test/queryClient';
import { changeLibrary, parseScore, type Change } from './libraryApi';

describe('personal score', () => {
  it.each(['8,7', '8.70', ' 8,700 '])('accepts %s', raw => expect(parseScore(raw)).toBe(8.7));
  it.each(['8.55', '0', '10.1', 'NaN', 'Infinity', '8.7000000000000001', '1e1', '', '1,2.3'])(
    'rejects %s before rounding', raw => expect(parseScore(raw)).toBeNull());
  it('accepts all 91 tenths including both boundaries', () => {
    for (let i = 10; i <= 100; i++) expect(parseScore(String(i / 10))).toBe(i / 10);
  });
});

const change: Change = { path: '/titles/example/rating', method: 'PUT', json: { rating: 8.7 } };
const session = { userId: 'viewer', generation: 1, accessToken: 'fixture' };
const keys = [['movies', 'detail', 'example'], ['library', 'stats'], ['library', 'ratings'], ['progress']];

function scenario() {
  const current = vi.fn<() => typeof session | null>(() => session);
  const api = new ApiClient('', { getAuthenticationSnapshot: current,
    refreshAccessToken: vi.fn(), onAuthenticationFailure: vi.fn() });
  const cache = createTestQueryClient(Infinity);
  for (const key of keys) cache.setQueryData(key, 1);
  const request = vi.spyOn(api, 'request').mockResolvedValue(undefined);
  return { current, api, cache, request };
}

it('invalidates all personal reads after success, cancelling stale in-flight data first', async () => {
  const { api, cache } = scenario();
  const late = cache.fetchQuery({ queryKey: ['library', 'history'], queryFn: () => new Promise(() => {}) });
  const cancelled = expect(late).rejects.toThrow();
  await changeLibrary(api, cache, change);
  await cancelled;
  for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(true);
});

it('restarts an interrupted rating refresh when an inline status write finishes', async () => {
  const { api, cache } = scenario();
  const queryKey = ['library', 'library', '/page', 0];
  const before = { rows: [{ section: 'library', title: { id: 'example' }, score: null }] };
  const after = { rows: [{ ...before.rows[0], status: 'WATCHING', score: 8.7 }] };
  cache.setQueryData(queryKey, before);
  const queryFn = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(after);
  const observer = new QueryObserver(cache, { queryKey, queryFn, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  try {
    const rating = changeLibrary(api, cache, change);
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1));
    await changeLibrary(api, cache, { path: '/me/library/example', method: 'PUT', json: { status: 'WATCHING' },
      inline: { pagePath: '/page', titleId: 'example', status: 'WATCHING' } });
    await rating;
    expect(cache.getQueryData(queryKey)).toEqual(after);
  } finally {
    unsubscribe();
  }
});

it.each([null, { ...session, generation: 2 }, { ...session, userId: 'next' }])(
  'ignores a late write after logout or identity change %j', async next => {
    const { api, cache, current } = scenario();
    const pending = changeLibrary(api, cache, change);
    current.mockReturnValue(next);
    await expect(pending).rejects.toBeInstanceOf(AuthenticationSupersededError);
    for (const key of keys) expect(cache.getQueryState(key)?.isInvalidated).toBe(false);
  });
