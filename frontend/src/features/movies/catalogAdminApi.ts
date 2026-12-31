import type { ApiClient } from '../../lib/api/client';
import type { PageMeta } from '../../lib/api/types';
import { decodeArt, type Artwork } from './artwork';
import type { MovieStatus } from './moviesApi';

export type FranchiseInput = {
  name: string;
  slug: string;
  description: string | null;
  status: MovieStatus;
};
export type Franchise = FranchiseInput & { id: string };
export type EpisodeInput = {
  displayLabel: string | null;
  name: string | null;
  synopsis: string | null;
  status: MovieStatus;
};
export type SourceStream = {
  index: number;
  type: 'VIDEO' | 'AUDIO' | 'SUBTITLE' | 'ATTACHMENT' | 'DATA';
  codec: string | null;
  language: string | null;
  outcome: 'ENCODED' | 'PRESERVED' | 'DROPPED';
  reason: 'ATTACHED_PICTURE' | 'ATTACHMENT' | 'TEXT_SUBTITLE' | 'DATA_STREAM' |
    'UNSUPPORTED_CODEC' | 'PGS_NOT_PRESERVED' | 'AUDIO_NOT_PACKAGED' | 'AUDIO_TRACK_CAP' | null;
};
export type AdminEpisode = EpisodeInput & {
  id: string;
  titleId: string;
  ordinal: number;
  videoStatus: string | null;
  currentReadyAssetId?: string | null;
  uploadTargetRevision?: string;
  sourceStreams?: SourceStream[] | null;
};
export const partRoles = ['MAIN', 'SIDE_STORY', 'SPIN_OFF', 'SPECIAL', 'RECAP', 'ALTERNATIVE'] as const;
export type PartRole = typeof partRoles[number];
export type FranchisePart = {
  id: string; title: string; status: MovieStatus; franchiseRole: PartRole;
  slug?: string; releaseYear?: number | null; posterImage?: Artwork | null;
};
type Page<T> = { items: T[]; page: PageMeta };
type FranchiseDetail = Page<FranchisePart> & { franchise: Franchise };

export const franchisesPath = '/admin/franchises';
export const episodesPath = (id: string) => `/admin/titles/${id}/episodes`;
export const episodePath = (id: string) => `/admin/episodes/${id}`;
export const franchiseKey = ['catalog-admin', 'franchises'] as const;
export const episodeKey = ['catalog-admin', 'episodes'] as const;

export async function loadAll<T, P extends Page<T> = Page<T>>(
  client: ApiClient, path: string, signal?: AbortSignal
): Promise<P> {
  const load = (page: number) => client.request<P>(`${path}?page=${page}&size=100`, { authenticated: true, signal });
  const first = await load(0);
  if (first.page.totalPages < 2) return first;
  const items = [...first.items];
  for (let page = 1; page < first.page.totalPages; page += 1) {
    items.push(...(await load(page)).items);
  }
  return { ...first, items };
}

export const listFranchises = (client: ApiClient, signal: AbortSignal) =>
  loadAll<Franchise>(client, franchisesPath, signal);

export async function getFranchise(client: ApiClient, id: string, signal?: AbortSignal) {
  const page = await loadAll<FranchisePart, FranchiseDetail>(client, `${franchisesPath}/${id}`, signal);
  return { ...page, items: page.items.map(part => ({
    ...part, posterImage: decodeArt(part.posterImage, part.id, 'poster', 'admin')
  })) };
}

/**
 * The order with `id` moved by `offset` places, or null when it is not in the order or would leave it. A move reads
 * the current order just before writing, so it never restores an order another admin has replaced since.
 */
export function movedOrder(ids: string[], id: string, offset: number): string[] | null {
  const index = ids.indexOf(id);
  const target = index + offset;
  if (index < 0 || target < 0 || target >= ids.length) return null;
  const moved = [...ids];
  [moved[index], moved[target]] = [moved[target], moved[index]];
  return moved;
}

export const getAdminEpisode = (client: ApiClient, id: string, signal?: AbortSignal) =>
  client.request<AdminEpisode>(episodePath(id), { authenticated: true, signal });

export function writeCatalog(client: ApiClient, method: 'POST' | 'PUT' | 'DELETE', path: string, json?: unknown) {
  return client.request<unknown>(path, { method, authenticated: true, json });
}
