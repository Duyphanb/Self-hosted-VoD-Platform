import type { ApiClient } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { listAdminMovies } from '../movies/adminMoviesApi';
import { listMovies, MOVIE_STATUSES, type MovieStatus, type MovieSummary } from '../movies/moviesApi';

export type CollectionFields = { name: string; description: string; titleIds: string[] };
export type Collection = CollectionFields & {
  id: string; status: MovieStatus; revision: string; homeRevision: string;
};
export type Transition = 'publish' | 'unpublish' | 'archive' | 'restore';
export type Home = { pinIds: string[]; heroTitleIds: string[]; revision: string; defaultConsumed: boolean };
type Directory = { items: Collection[]; totalElements: number; page: number; size: number };
type Orders = Partial<Pick<Home, 'pinIds' | 'heroTitleIds'>>;

const collections = '/admin/collections';
const home = '/admin/home-editorial';

function requireData(valid: boolean): asserts valid {
  if (!valid) throw new Error('Invalid editorial response');
}

function orderedIds(ids: string[], limit: number) {
  return Array.isArray(ids) && ids.length <= limit && ids.every(isCanonicalUuid) && new Set(ids).size === ids.length;
}

// Keep revisions as decimal strings through the entire edit, even above Number.MAX_SAFE_INTEGER.
function revision(value: string) {
  return typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function collectionResult(item: Collection, expectedId?: string) {
  requireData(isCanonicalUuid(item?.id) && (!expectedId || item.id === expectedId)
    && typeof item.name === 'string' && typeof item.description === 'string' && MOVIE_STATUSES.includes(item.status)
    && orderedIds(item.titleIds, 200) && revision(item.revision) && revision(item.homeRevision));
  return item;
}

function homeResult(item: Home) {
  requireData(orderedIds(item?.pinIds, 3) && orderedIds(item.heroTitleIds, 5)
    && typeof item.defaultConsumed === 'boolean' && revision(item.revision));
  return item;
}

export async function listCollections(
  client: ApiClient, page: number, status: MovieStatus | null, signal: AbortSignal
) {
  const params = new URLSearchParams({ page: String(page), size: '20' });
  if (status) params.set('status', status);
  const result = await client.request<Directory>(`${collections}?${params}`, { authenticated: true, signal });
  requireData(result?.page === page && result.size === 20 && Array.isArray(result.items) && result.items.length <= 20
    && Number.isSafeInteger(result.totalElements) && result.totalElements >= 0);
  result.items.forEach(item => collectionResult(item));
  return result;
}

export async function writeCollection(
  client: ApiClient, original: Collection | null, fields: CollectionFields, action?: Transition
) {
  const path = original ? `${collections}/${original.id}` : collections;
  const json = !original ? fields : action
    ? { expectedRevision: original.revision, expectedHomeRevision: original.homeRevision }
    : { ...fields, expectedRevision: original.revision };
  return collectionResult(await client.request<Collection>(action ? `${path}/${action}` : path, {
    authenticated: true, method: original && !action ? 'PUT' : 'POST', json
  }), original?.id);
}

export async function writeHome(client: ApiClient, original: Home, orders: Orders) {
  return homeResult(await client.request<Home>(home, {
    authenticated: true, method: 'PUT', json: { expectedHomeRevision: original.revision, ...orders }
  }));
}

export async function openEditor(client: ApiClient, editor: string, signal: AbortSignal) {
  const options = { authenticated: true, signal };
  if (editor === 'home') return homeResult(await client.request<Home>(home, options));
  if (editor === 'new') return null;
  requireData(isCanonicalUuid(editor));
  return collectionResult(await client.request<Collection>(`${collections}/${editor}`, options), editor);
}

export type Choice = {
  id: string;
  label: string;
  status: MovieSummary['status'];
  eligible?: boolean;
  playable?: boolean;
  members?: string[];
  movie?: Pick<MovieSummary, 'id' | 'title' | 'slug' | 'posterImage'>;
};

export type Source = 'titles' | 'visible' | 'pins';

// D2 exposes ordered IDs only. Resolve names in pages instead of one request per member.
// Only the viewer projection excludes draft episodes from the playable count.
export async function choices(client: ApiClient, source: Source, page: number, signal: AbortSignal) {
  const items: Choice[] = [];
  if (source === 'pins') {
    const result = await listCollections(client, page, 'PUBLISHED', signal);
    for (const { id, name, status, titleIds } of result.items) {
      if (status === 'PUBLISHED') items.push({ id, label: name, status, members: titleIds });
    }
    return { items, totalPages: Math.ceil(result.totalElements / result.size) };
  }
  const query = { page, size: 100, sort: 'title' } as const;
  const result = source === 'titles'
    ? await listAdminMovies(client, { ...query, status: null }, signal)
    : await listMovies(client, { ...query, year: null, genre: null }, signal);
  for (const { id, title, slug, releaseYear, status, contentType, videoStatus, posterImage } of result.items) {
    const label = releaseYear === null ? title : `${title} (${releaseYear})`;
    // Only the admin projection may supply the poster, including for unpublished titles.
    if (source === 'titles') {
      items.push({ id, label, status, movie: { id, title: label, slug, posterImage } });
      continue;
    }
    // Keep resolved IDs for pagination. Browse can list a movie without a released asset,
    // but ADR-021 D3 admits only playable movies and allows published series shells.
    const playable = videoStatus === 'READY';
    const eligible = status === 'PUBLISHED' && contentType !== 'UNKNOWN'
      && (contentType !== 'MOVIE' || playable);
    items.push({ id, label, status, eligible, playable });
  }
  return { items, totalPages: result.page.totalPages };
}
