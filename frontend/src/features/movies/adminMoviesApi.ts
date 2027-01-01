import { revision } from '../admin/revisions';
import type { ApiClient, UploadOptions } from '../../lib/api/client';
import type { PageMeta } from '../../lib/api/types';
import { isCanonicalUuid } from '../../lib/uuid';
import {
  decodeMovieDetail, decodeMoviePage, InvalidMovieResponseError,
  UNKNOWN_ENUM_VALUE, VIDEO_ASSET_STATUSES,
  type CONTENT_TYPES, type CreditRole, type MaturityRating, type MovieDetail, type MoviePage, type MovieSort,
  type MovieStatus, type UnknownEnumValue, type VideoAssetStatus
} from './moviesApi';
import { decodeArt } from './artwork';
import { partRoles, type PartRole } from './catalogAdminApi';

export type AdminTitleDetail = MovieDetail & {
  version: string;
  genreEntries: Genre[];
  franchiseOrderVersion?: string;
  franchiseRole: PartRole | null;
};

export interface AdminMovieListQuery {
  page: number;
  size: number;
  status: MovieStatus | null;
  sort: MovieSort;
}

export interface CatalogEntry { id: string; name: string; slug: string }
export type Genre = CatalogEntry;
export type Person = CatalogEntry;
export interface PersonPage { items: Person[]; page: PageMeta }

export interface UpsertMovieRequest {
  title: string;
  slug: string;
  description: string;
  releaseYear: number | null;
  maturityRating: MaturityRating | null;
  genreIds: string[];
  expectedVersion?: string;
  expectedFranchiseOrders?: { franchiseId: string; expectedVersion: string }[];
  people: { personId: string; role: CreditRole }[];
  status: MovieStatus;
  partLabel: string | null;
  /** Required on PUT; a create without it means MOVIE. */
  contentType: typeof CONTENT_TYPES[number];
  franchiseId: string | null;
  franchiseOrder: number | null;
  expectedEpisodeCount?: number | null;
  franchiseRole?: PartRole | null;
}

export interface VideoAssetStatusResponse {
  videoAssetId: string;
  status: VideoAssetStatus | UnknownEnumValue;
  message?: string;
}

export class UnexpectedUploadResponseError extends Error {
  readonly bodySent = true;

  constructor() {
    super('The upload returned an unexpected response status');
    this.name = 'UnexpectedUploadResponseError';
  }
}

export async function uploadMovieVideo(
  client: ApiClient, movieId: string, file: File, declaredType: string, options?: UploadOptions
): Promise<{ response: VideoAssetStatusResponse | null }> {
  const canonicalId = movieId.toLowerCase();
  if (!isCanonicalUuid(canonicalId)) throw new Error('A valid movie ID is required');
  const body = new FormData();
  // Only fill a missing browser MIME declaration. Preserve the original file name.
  if (file.type === '') body.append('file', file.slice(0, file.size, declaredType), file.name);
  else body.append('file', file, file.name);
  const result = await client.upload(`/admin/episodes/${canonicalId}/video`, body, options);
  if (result.status !== 202) throw new UnexpectedUploadResponseError();
  return { response: decodeVideoAssetStatusResponse(result.payload) };
}

export function decodeVideoAssetStatusResponse(value: unknown): VideoAssetStatusResponse | null {
  if (!isRecord(value) || !isCanonicalUuid(value.videoAssetId) || typeof value.status !== 'string'
    || (value.message !== undefined && typeof value.message !== 'string')) return null;
  const status = VIDEO_ASSET_STATUSES.find((candidate) => candidate === value.status) ?? UNKNOWN_ENUM_VALUE;
  return { videoAssetId: value.videoAssetId, status,
    ...(value.message === undefined ? {} : { message: value.message }) };
}

export async function listAdminMovies(
  client: ApiClient, query: AdminMovieListQuery, signal?: AbortSignal
): Promise<MoviePage> {
  const search = new URLSearchParams({ page: String(query.page), size: String(query.size), sort: query.sort });
  if (query.status !== null) search.set('status', query.status);
  return decodeMoviePage(await client.request<unknown>(`/admin/titles?${search}`, { authenticated: true, signal }), 'admin');
}

export async function createMovie(
  client: ApiClient, payload: UpsertMovieRequest, signal?: AbortSignal
): Promise<AdminTitleDetail> {
  return requireMovie(await client.request<unknown>('/admin/titles', {
    authenticated: true, method: 'POST', expectedStatus: 201, json: payload, signal
  }));
}

export async function getAdminMovie(
  client: ApiClient, movieId: string, signal?: AbortSignal
): Promise<AdminTitleDetail> {
  return requireMovie(await client.request<unknown>(moviePath(movieId), { authenticated: true, signal }));
}

export async function updateMovie(
  client: ApiClient, movieId: string, payload: UpsertMovieRequest, signal?: AbortSignal
): Promise<AdminTitleDetail> {
  return requireMovie(await client.request<unknown>(moviePath(movieId), { authenticated: true, method: 'PUT', expectedStatus: 200, json: payload, signal }));
}

export async function archiveMovie(client: ApiClient, movieId: string, version: string, signal?: AbortSignal) {
  await client.request<void>(moviePath(movieId) + '?expectedVersion=' + revision(version),
    { authenticated: true, method: 'DELETE', expectedStatus: 204, signal });
}

export async function createGenre(client: ApiClient, name: string): Promise<Genre> {
  return requireCatalogEntry(await client.request<unknown>('/admin/genres', {
    authenticated: true, method: 'POST', expectedStatus: 201, json: { name }
  }));
}

export async function listAdminGenres(client: ApiClient, signal?: AbortSignal): Promise<Genre[]> {
  const response = await client.request<unknown>('/admin/genres', { authenticated: true, signal });
  if (!Array.isArray(response)) throw new InvalidMovieResponseError('Server returned invalid genres');
  return response.map(requireCatalogEntry);
}

export async function searchPeople(client: ApiClient, q: string, page = 0, signal?: AbortSignal,
  size = 20): Promise<PersonPage> {
  const search = new URLSearchParams({ page: String(page), size: String(size) });
  if (q !== '') search.set('q', q);
  const response = await client.request<unknown>(`/admin/people?${search}`, { authenticated: true, signal });
  if (!isRecord(response) || !Array.isArray(response.items)) throw new InvalidMovieResponseError('Server returned invalid people');
  return { items: response.items.map(requireCatalogEntry), page: requirePageMeta(response.page) };
}

export async function createPerson(client: ApiClient, name: string, signal?: AbortSignal): Promise<Person> {
  return requireCatalogEntry(await client.request<unknown>('/admin/people', {
    authenticated: true, method: 'POST', json: { name }, signal
  }));
}

function moviePath(movieId: string): string {
  const canonicalId = movieId.toLowerCase();
  if (!isCanonicalUuid(canonicalId)) throw new Error('A valid movie ID is required');
  return `/admin/titles/${canonicalId}`;
}

function requireMovie(value: unknown): AdminTitleDetail {
  if (!isRecord(value) || !Array.isArray(value.genres)) throw new InvalidMovieResponseError('Invalid genres');
  const genreEntries = value.genres.map(requireCatalogEntry);
  const movie = decodeMovieDetail({ ...value, genres: genreEntries.map(genre => genre.name) });
  if (!movie) throw new InvalidMovieResponseError('Server returned an invalid movie');
  const role = isRecord(value) ? value.franchiseRole : null;
  const franchiseRole = partRoles.find(candidate => candidate === role) ?? null;
  if (movie.franchise && !franchiseRole) throw new InvalidMovieResponseError('Invalid franchise role');
  return {
    ...movie, franchiseRole, version: revision(value.version), genreEntries,
    ...(movie.franchise && isRecord(value.franchise)
      ? { franchiseOrderVersion: revision(value.franchise.orderVersion) } : {}),
    ...(isRecord(value) && value.posterImage !== undefined
      ? { posterImage: decodeArt(value.posterImage, movie.id, 'poster', 'admin') } : {}),
    ...(isRecord(value) && value.backdropImage !== undefined
      ? { backdropImage: decodeArt(value.backdropImage, movie.id, 'backdrop', 'admin') } : {})
  };
}

function requireCatalogEntry(value: unknown): CatalogEntry {
  if (!isRecord(value) || !isCanonicalUuid(value.id) || typeof value.name !== 'string' || typeof value.slug !== 'string') {
    throw new InvalidMovieResponseError('Server returned an invalid genre or person');
  }
  return { id: value.id, name: value.name, slug: value.slug };
}

function requirePageMeta(value: unknown): PageMeta {
  if (!isRecord(value) || !nonNegativeInteger(value.page) || !nonNegativeInteger(value.size)
    || !nonNegativeInteger(value.totalElements) || !nonNegativeInteger(value.totalPages)) {
    throw new InvalidMovieResponseError('Server returned invalid pagination');
  }
  return { page: value.page, size: value.size, totalElements: value.totalElements, totalPages: value.totalPages };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
