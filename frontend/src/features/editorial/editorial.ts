import { useQuery } from '@tanstack/react-query';
import { isCanonicalUuid } from '../../lib/uuid';
import { useApiClient, useAuth } from '../auth/AuthContext';
import { decodeArt } from '../movies/artwork';
import { decodeHomeSummary } from '../movies/homeMetadata';

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid editorial response');
}

function object(value: unknown): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
}

function list(value: unknown, max: number) {
  check(Array.isArray(value) && value.length <= max);
  return value as unknown[];
}

function name(value: unknown) {
  check(typeof value === 'string' && value.trim());
  return value;
}

export function decodeHero(value: unknown) {
  return list(value, 5).map(item => {
    object(item);
    const { titleId, episodeId, action } = item;
    check(isCanonicalUuid(titleId) && isCanonicalUuid(episodeId));
    check(action === 'WATCH' || action === 'RESUME' || action === 'REPLAY');
    return {
      titleId, episodeId, action, title: name(item.title), backdrop: decodeArt(item.backdrop, titleId, 'backdrop')
    } as const;
  });
}

export type Slide = ReturnType<typeof decodeHero>[number];

function chip(item: unknown) {
  object(item);
  check(isCanonicalUuid(item.id));
  return { id: item.id, name: name(item.name) };
}

function count(item: Record<string, unknown>) {
  const n = item.visibleCount;
  check(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 200);
  return n;
}

function member(item: unknown) {
  const movie = decodeHomeSummary(item);
  check(movie?.status === 'PUBLISHED');
  return movie;
}

export function decodePins(value: unknown) {
  return list(value, 3).map(item => {
    object(item);
    const visibleCount = count(item);
    const items = list(item.items, 12).map(member);
    check(visibleCount >= 4 && items.length === Math.min(12, visibleCount));
    return { ...chip(item), visibleCount, items };
  });
}

// A collage has no parallel array of owner IDs. Recover only the canonical title segment,
// then validate every path, version, size and byte limit with the existing viewer decoder.
function poster(value: unknown) {
  if (!value || typeof value !== 'object' || !('variants' in value) || !Array.isArray(value.variants)) return null;
  const path = value.variants[0]?.path;
  return typeof path === 'string' ? decodeArt(value, path.split('/')[2], 'poster') : null;
}

function summary(value: unknown) {
  object(value);
  const visibleCount = count(value);
  const posters = list(value.posters, Math.min(4, visibleCount)).map(poster);
  return { ...chip(value), visibleCount, posters };
}

function paged<T>(value: unknown, page: number, decode: (raw: unknown) => T) {
  object(value);
  const { totalElements, size } = value;
  check(value.page === page && size === 20 && typeof totalElements === 'number'
    && Number.isSafeInteger(totalElements) && totalElements >= 0);
  const items = list(value.items, size).map(decode);
  check(items.length === Math.min(size, Math.max(0, totalElements - page * size)));
  return { items, totalElements, page, size };
}

export function decodeDirectory(value: unknown, page: number) {
  return paged(value, page, summary);
}

export function decodeDetail(value: unknown, page: number) {
  object(value);
  const header = summary(value);
  const members = paged(value.members, page, member);
  check(typeof value.description === 'string' && members.totalElements === header.visibleCount);
  return { ...header, description: value.description, members };
}

export function decodeChips(value: unknown, page: number) {
  return paged(value, page, chip);
}

export function useEditorial<T>(path: string, decode: (value: unknown, page: number) => T, page?: number) {
  const apiClient = useApiClient();
  const { user, generation } = useAuth();
  const url = page === undefined ? path : path + '?page=' + page + '&size=20';
  return useQuery({
    queryKey: ['editorial', user?.id, generation, url, page],
    queryFn: async ({ signal }) => decode(await apiClient.request(url, {
      authenticated: true, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
    }), page ?? 0),
    enabled: !!user,
    // Start the bounded request even when offline, then revalidate on reconnect.
    networkMode: 'offlineFirst',
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always'
  });
}
