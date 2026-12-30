import { createContext, useContext } from 'react';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AuthenticationSupersededError, type ApiClient } from '../../lib/api/client';
import { useApiClient } from '../auth/AuthContext';
import { decodeEpisodeSummary, decodeMovieSummary, LIBRARY_STATUSES, movieKeys } from '../movies/moviesApi';
import { progressKeys } from '../progress/continueWatchingQueries';

export type Status = typeof LIBRARY_STATUSES[number];
export const libraryKey = ['library'] as const;
export const LibraryFeedback = createContext<((message: string) => void) | null>(null);
export type Change = {
  feedback?: string;
  path: string;
  method: 'DELETE' | 'PUT';
  json?: { rating: number } | { status: Status };
  inline?: { pagePath: string; titleId: string; status: Status | null };
};

export function parseScore(text: string) {
  // Validate digits first: Number alone can round a long, non-zero tail away.
  const match = /^(10|[1-9])(?:[.,](\d)0*)?$/.exec(text.trim());
  if (!match) return null;
  const score = Number(match[1]) + Number(match[2] ?? 0) / 10;
  return score <= 10 ? score : null;
}

export async function changeLibrary(api: ApiClient, cache: QueryClient, change: Change,
  identity = api.getAuthenticationSnapshot()) {
  function assertOwner() {
    const now = api.getAuthenticationSnapshot();
    if (!identity || now?.userId !== identity.userId || now.generation !== identity.generation) {
      throw new AuthenticationSupersededError();
    }
  }
  if (!identity) throw new AuthenticationSupersededError();
  const { path, inline, feedback: _feedback, ...options } = change;
  await api.request(path, { ...options, authenticated: true, identity });
  assertOwner();
  // AuthProvider clears this cache on identity changes. Cancel even the first
  // pending read (which invalidateQueries alone would reuse).
  const keys = [libraryKey, movieKeys.all, progressKeys.all];
  // Keep the row for an isolated inline edit. If another write is refreshing this
  // page, restart that read after cancellation so its other fields are not lost.
  const retained = inline && cache.getQueryCache().find({
    queryKey: [...libraryKey, 'library', inline.pagePath], exact: false, type: 'active', fetchStatus: 'idle'
  });
  await Promise.all(keys.map(queryKey => cache.cancelQueries({ queryKey })));
  assertOwner();
  if (inline && retained?.state.data) {
    cache.setQueryData<ReturnType<typeof decodePage>>(retained.queryKey, data => data && ({
      ...data,
      rows: data.rows.map(row => row.section === 'library' && row.title.id === inline.titleId
        ? { ...row, status: inline.status } : row)
    }));
    retained.invalidate();
  }
  await Promise.all(keys.map(queryKey => cache.invalidateQueries({
    queryKey, predicate: query => query !== retained || !retained.state.data
  })));
  assertOwner();
}

export function useChange(onError?: (error: unknown) => void) {
  const api = useApiClient();
  const cache = useQueryClient();
  const identity = api.getAuthenticationSnapshot();
  const announce = useContext(LibraryFeedback);
  return useMutation({
    mutationFn: (change: Change) => changeLibrary(api, cache, change, identity),
    retry: false,
    onMutate: () => announce?.(''),
    onSuccess: (_, change) => announce?.(change.feedback ?? strings.library.saved),
    onError
  });
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid library response');
}

function record(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
}

function count(n: unknown): asserts n is number {
  check(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
}

function rating(n: unknown): asserts n is number {
  check(typeof n === 'number' && n >= 1 && n <= 10 && Number.isInteger(n * 10));
}

export type Section = 'library' | 'ratings' | 'history';

function decodeRow(item: unknown, section: Section) {
  record(item);
  const title = decodeMovieSummary(item.title);
  check(title);
  if (section === 'history') {
    const episode = decodeEpisodeSummary(item.episode);
    check(episode && episode.titleId === title.id && typeof item.lastWatchedAt === 'string'
      && Number.isFinite(Date.parse(item.lastWatchedAt)));
    check(item.completedAt == null || typeof item.completedAt === 'string');
    return { section, title, episode, completed: item.completedAt != null, date: item.lastWatchedAt } as const;
  }
  if (section === 'ratings') {
    rating(item.rating);
    check(typeof item.ratedAt === 'string');
    return { section, title, score: item.rating, date: item.ratedAt } as const;
  }
  record(item.title);
  count(item.title.playableEpisodeCount);
  count(item.watchedEpisodeCount);
  check(item.watchedEpisodeCount <= item.title.playableEpisodeCount);
  if (item.userRating !== null) rating(item.userRating);
  const status = item.status;
  check(status === null || LIBRARY_STATUSES.some(s => s === status));
  check(typeof item.activityAt === 'string');
  return { section, title, score: item.userRating, status: status as Status | null, date: item.activityAt,
    watched: item.watchedEpisodeCount, total: item.title.playableEpisodeCount } as const;
}

export function decodePage(value: unknown, section: Section, page: number) {
  record(value);
  record(value.page);
  const { totalPages, totalElements, size } = value.page;
  count(totalPages);
  count(totalElements);
  check(size === 20 && value.page.page === page && totalPages === Math.ceil(totalElements / size)
    && Array.isArray(value.items) && value.items.length === Math.min(size, Math.max(0, totalElements - page * size)));
  return { rows: value.items.map(item => decodeRow(item, section)), totalPages, totalElements };
}

export function decodeStats(value: unknown) {
  record(value);
  const { statusCounts, allAvailableWatchedTitleCount, completedEpisodeCount, topGenres,
    completedEpisodeDuration, ratings } = value;
  record(statusCounts);
  const statuses = LIBRARY_STATUSES.map(status => {
    const n = statusCounts[status];
    count(n);
    return { status, n };
  });
  count(allAvailableWatchedTitleCount);
  count(completedEpisodeCount);
  record(completedEpisodeDuration);
  const { estimatedSeconds, unknownEpisodeCount } = completedEpisodeDuration;
  count(estimatedSeconds);
  count(unknownEpisodeCount);
  check(Array.isArray(topGenres));
  const genres = topGenres.map((genre: unknown) => {
    record(genre);
    check(typeof genre.id === 'string' && typeof genre.name === 'string');
    count(genre.titleCount);
    return { id: genre.id, name: genre.name, total: genre.titleCount };
  });
  record(ratings);
  const { ratedTitleCount, meanRating, distribution } = ratings;
  count(ratedTitleCount);
  if (meanRating !== null) rating(meanRating);
  check((meanRating === null) === (ratedTitleCount === 0));
  check(Array.isArray(distribution) && distribution.length === 10);
  const ranges = distribution.map((range: unknown, i) => {
    record(range);
    check(range.min === i + 1 && range.max === Math.min(10, i + 1.9));
    count(range.count);
    return { min: range.min, max: range.max, n: range.count };
  });
  check(ranges.reduce((sum, r) => sum + r.n, 0) === ratedTitleCount);
  return { statuses, allAvailableWatchedTitleCount, completedEpisodeCount, genres, estimatedSeconds,
    unknownEpisodeCount, ratedTitleCount, meanRating, ranges };
}
