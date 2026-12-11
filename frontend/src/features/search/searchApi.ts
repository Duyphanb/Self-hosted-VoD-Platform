import type { ApiClient } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { CONTENT_TYPES, decodeMoviePage, MOVIE_PAGE_SIZE } from '../movies/moviesApi';
import type { SearchState } from './searchState';

interface SearchSuggestion {
  titleId: string;
  displayTitle: string;
  matchedName: string | null;
  contentType: typeof CONTENT_TYPES[number];
  partLabel: string | null;
  releaseYear: number | null;
  franchiseName: string | null;
}

export async function findSuggestions(client: ApiClient, q: string, signal: AbortSignal) {
  const result = await client.request<unknown>('/search/suggestions', {
    authenticated: true, method: 'POST', json: { q }, signal
  });
  if (!isRecord(result) || typeof result.query !== 'string'
    || !Array.isArray(result.items) || result.items.length > 5) {
    throw new Error('Invalid search suggestions');
  }
  const items = result.items.map(decodeSuggestion);
  if (new Set(items.map((item) => item.titleId)).size !== items.length) {
    throw new Error('Duplicate search suggestions');
  }
  return items;
}

export async function findTitles(client: ApiClient, { page, ...body }: SearchState, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(page - 1), size: String(MOVIE_PAGE_SIZE) });
  const result = await client.request<unknown>(`/search?${params}`, {
    authenticated: true, method: 'POST', json: body, signal
  });
  if (!isRecord(result) || typeof result.query !== 'string'
    || typeof result.approximate !== 'boolean' || !Array.isArray(result.items)) {
    throw new Error('Invalid search results');
  }
  const items = result.items.map((item: unknown) => {
    if (!isRecord(item) || !nullableText(item.matchedName)) throw new Error('Invalid search hit');
    return item.title;
  });
  return { ...decodeMoviePage({ items, page: result.page }), approximate: result.approximate };
}

function decodeSuggestion(value: unknown): SearchSuggestion {
  if (!isRecord(value) || !isCanonicalUuid(value.titleId) || typeof value.displayTitle !== 'string'
    || !nullableText(value.matchedName) || !nullableText(value.partLabel) || !nullableText(value.franchiseName)
    || !nullableYear(value.releaseYear)) {
    throw new Error('Invalid search suggestion');
  }
  const contentType = CONTENT_TYPES.find((type) => type === value.contentType);
  if (!contentType) throw new Error('Invalid suggestion content type');
  return {
    titleId: value.titleId,
    displayTitle: value.displayTitle,
    matchedName: value.matchedName,
    contentType,
    partLabel: value.partLabel,
    releaseYear: value.releaseYear,
    franchiseName: value.franchiseName
  };
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function nullableYear(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
