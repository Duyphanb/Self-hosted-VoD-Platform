import type { QueryClient } from '@tanstack/react-query';
import type { ApiClient } from '../../lib/api/client';
import { partRoles } from './catalogAdminApi';
import {
  decodeEpisodeSummary, decodeMovieSummary, decodePageMeta, type EpisodeSummary, InvalidMovieResponseError, movieKeys
} from './moviesApi';

export type PartOrder = 'viewing' | 'release';

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new InvalidMovieResponseError();
}

// A reorder between pages can duplicate or omit an item. Never derive navigation from an incomplete list.
async function collection<T extends { id: string }>(
  client: ApiClient, path: string, signal: AbortSignal, decode: (raw: unknown) => T
) {
  const items: T[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  let first: unknown;
  for (let page = 0; ; page++) {
    const separator = path.includes('?') ? '&' : '?';
    const data = await client.request<Record<string, unknown>>(`${path}${separator}page=${page}&size=100`, {
      authenticated: true, signal
    });
    const meta = decodePageMeta(data?.page);
    requireValid(meta && meta.page === page && Array.isArray(data.items));
    if (!page) first = data.franchise;
    total ??= meta.totalElements;
    requireValid(total === meta.totalElements);
    for (const raw of data.items) {
      const item = decode(raw);
      requireValid(!ids.has(item.id));
      ids.add(item.id);
      items.push(item);
    }
    if (page + 1 >= meta.totalPages) break;
    requireValid(data.items.length && items.length < total);
  }
  requireValid(items.length === total);
  return { items, first };
}

export async function getParts(client: ApiClient, id: string, order: PartOrder, signal: AbortSignal) {
  const { items, first } = await collection(client, `/franchises/${id}?order=${order}`, signal, raw => {
    const movie = decodeMovieSummary(raw);
    const role = partRoles.find(value => value === (raw as { franchiseRole?: unknown })?.franchiseRole);
    requireValid(movie?.status === 'PUBLISHED' && movie.franchise?.id === id && role);
    return { ...movie, franchise: movie.franchise, role };
  });
  const franchise = first as Record<string, unknown>;
  requireValid(franchise?.id === id && franchise.status === 'PUBLISHED' && typeof franchise.name === 'string');
  return { items, name: franchise.name, description: typeof franchise.description === 'string'
    ? franchise.description : null };
}

// PostgreSQL orders by last_played_at, then UUID, both descending. Date.parse truncates after
// milliseconds, so compare the remainder of the fractional second before breaking a tie by UUID.
function playedAt(item: EpisodeSummary) {
  const timestamp = item.progress?.lastPlayedAt ?? '';
  const fraction = /\.(\d+)/.exec(timestamp)?.[1] ?? '';
  return { millis: Date.parse(timestamp), micros: Number(fraction.padEnd(6, '0').slice(3, 6)) };
}

export function latestEpisode(items: EpisodeSummary[]) {
  return items.filter(item => item.progress).sort((a, b) => {
    const left = playedAt(a);
    const right = playedAt(b);
    return right.millis - left.millis || right.micros - left.micros || b.id.localeCompare(a.id);
  })[0];
}

export function resumePosition(item: EpisodeSummary, seconds = item.durationSeconds) {
  const progress = item.progress;
  const duration = seconds === undefined ? progress?.durationSeconds : seconds;
  if (!progress || progress.finished || (duration != null && progress.currentSeconds >= duration)) return 0;
  return progress.currentSeconds;
}

export async function refreshEpisodes(cache: QueryClient, titleId: string) {
  const queryKey = movieKeys.episodes(titleId);
  // A pending first read can predate the save or recheck. Invalidation alone would reuse that read.
  await cache.cancelQueries({ queryKey });
  await cache.invalidateQueries({ queryKey });
}

export async function getEpisodes(client: ApiClient, id: string, signal: AbortSignal) {
  let ordinal = 0;
  const { items } = await collection(client, `/titles/${id}/episodes`, signal, raw => {
    const item = decodeEpisodeSummary(raw);
    requireValid(item && item.titleId === id && item.ordinal > ordinal);
    ordinal = item.ordinal;
    return item;
  });
  return items;
}

export async function getSynopsis(client: ApiClient, titleId: string, id: string, signal: AbortSignal) {
  const data = await client.request<Record<string, unknown>>(`/episodes/${id}`, { authenticated: true, signal });
  const episode = decodeEpisodeSummary(data?.episode);
  requireValid(episode?.id === id && episode.titleId === titleId
    && (data.synopsis === null || typeof data.synopsis === 'string'));
  return data.synopsis;
}
