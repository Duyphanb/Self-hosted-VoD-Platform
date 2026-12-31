import { vietnameseStrings as strings } from '../../strings/vi';
import { isCanonicalUuid } from '../../lib/uuid';
import type { ApiClient } from '../../lib/api/client';
import { parseGenre, parseReleaseYear } from '../movies/movieListParams';
import { decodeMoviePage } from '../movies/moviesApi';
import { findTitles } from './searchApi';

export const orders = {
  added: strings.viewer.added, 'release-desc': strings.viewer.newest,
  'release-asc': strings.viewer.oldest, 'rating-desc': strings.viewer.highest,
  'rating-asc': strings.viewer.lowest
};
export type Genre = { id: string; name: string; slug: string };
export async function genreOptions(client: ApiClient, signal: AbortSignal): Promise<Genre[]> {
  const data = await client.request<Genre[]>('/titles/genre-options', { authenticated: true, signal });
  if (!Array.isArray(data) || !data.every(g => g && isCanonicalUuid(g.id)
    && typeof g.name === 'string' && typeof g.slug === 'string')) throw new Error('Invalid genre options');
  return data;
}

const filters = ['genre','type','types','genreId','requiredGenreId','genreMode','year','yearFrom','yearTo',
  'libraryStatus','ratingMin','ratingMax','progress','unrated','sort'];
// A section is navigation context, independent of the editable type selection.
export function presetTypes(params: URLSearchParams) {
  switch (params.get('section')) {
    case 'movies': return ['MOVIE'];
    case 'series': return ['TV_SEASON', 'OVA', 'ONA', 'SPECIAL'];
    default: return [];
  }
}
export function applied(raw: string, search: boolean) {
  const params = new URLSearchParams(raw);
  if (search || params.has('anime') || !presetTypes(params).length) params.delete('section');
  if (!params.has('type')) presetTypes(params).forEach(type => params.append('type', type));
  // Batch B represents an explicit opt-out as type=all only in the URL.
  if (params.has('section')) params.delete('type', 'all');
  for (const key of [...params.keys()]) {
    if (!filters.includes(key) && !['page','anime','list','listPage','section'].includes(key)
      && !(search && key === 'q')) params.delete(key);
  }
  if (!parseGenre(params.get('genre'))) params.delete('genre');
  if (!parseReleaseYear(params.get('year'))) params.delete('year');
  // BrowseFilters validates raw occurrences before comparing UUIDs as a set.
  for (const key of ['genreId', 'requiredGenreId']) {
    const values = params.getAll(key).map(value => value.toLowerCase());
    if (!values.length || values.length > (key === 'genreId' ? 20 : 1) || !values.every(isCanonicalUuid)) continue;
    params.delete(key);
    for (const id of new Set(values)) params.append(key, id);
  }
  const page = Number(params.get('page'));
  params.set('page', String(Number.isInteger(page) && page >= 1 && page <= 10001 ? page : 1));
  if (!params.has('sort')) params.set('sort', search ? 'relevance' : 'added');
  params.set('size','24');
  return params;
}

export function removeValue(params: URLSearchParams, key: string, value: string) {
  params.delete(key, value);
  if (!params.has('genreId')) params.delete('genreMode');
}

// D15 has one required genre and one AND/OR group. Keep the bookmarked topic in
// the intersection when switching to Anime. Never silently broaden a disjunction.
export function requireAnime(request: URLSearchParams, anime: string) {
  const topic = request.get('requiredGenreId');
  const genres = request.getAll('genreId');
  if (request.getAll('requiredGenreId').length > 1 || (topic !== null && !isCanonicalUuid(topic))
    || genres.length > 20 || !genres.every(isCanonicalUuid)) return false;
  request.set('requiredGenreId', anime);
  if (!topic || topic === anime) return true;
  if (request.get('genreMode') === 'OR') {
    if (genres.includes(anime) || genres.includes(topic)) {
      // A required genre already satisfies the OR group.
      request.delete('genreId');
    } else if (genres.length > 1) return false;
    request.delete('genreMode');
  }
  // The required slot already enforces Anime, even with a full AND list.
  request.delete('genreId', anime);
  const remaining = request.getAll('genreId');
  if (!remaining.includes(topic)) {
    if (remaining.length >= 20) return false;
    request.append('genreId', topic);
  }
  return true;
}

export async function loadViewer(client: ApiClient, params: URLSearchParams, search: boolean, signal: AbortSignal) {
  const query = new URLSearchParams();
  const body: Record<string, unknown> = { q: params.get('q') };
  for (const key of filters) {
    const values = params.getAll(key);
    if (!values.length) continue;
    if (!search) {
      values.forEach(value => query.append(key === 'types' ? 'type' : key, value));
    } else if (['genreId','libraryStatus','types'].includes(key)) body[key] = values;
    else if (key.startsWith('year') || key.startsWith('rating')) body[key] = Number(values[0]);
    else if (key === 'unrated') body[key] = values[0] === 'true';
    else body[key] = values[0];
  }
  const page = Number(params.get('page')) - 1;
  query.set('page', String(page));
  query.set('size','24');
  if (search) return findTitles(client, body, query, signal);
  const data = await client.request<unknown>(`/titles?${query}`, { authenticated: true, signal });
  return { ...decodeMoviePage(data), approximate: false };
}
