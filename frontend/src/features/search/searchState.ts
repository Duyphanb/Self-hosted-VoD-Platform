import { parseGenre, parseReleaseYear } from '../movies/movieListParams';
import { CONTENT_TYPES } from '../movies/moviesApi';

export interface SearchFilters {
  genre: string | null;
  year: number | null;
  type: typeof CONTENT_TYPES[number] | null;
}

export interface SearchState extends SearchFilters {
  q: string;
  page: number;
}

export function readSearchState(hash: string): SearchState {
  const params = new URLSearchParams(hash.slice(1));
  const page = Number(params.get('page'));
  return {
    q: params.get('q') ?? '',
    genre: parseGenre(params.get('genre') ?? ''),
    year: parseReleaseYear(params.get('year') ?? ''),
    type: CONTENT_TYPES.find((type) => type === params.get('type')) ?? null,
    page: Number.isInteger(page) && page >= 1 && page <= 10001 ? page : 1
  };
}

export function searchLocation({ q, genre, year, type, page }: SearchState) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (genre !== null) params.set('genre', genre);
  if (year !== null) params.set('year', String(year));
  if (type !== null) params.set('type', type);
  if (page > 1) params.set('page', String(page));
  return { pathname: '/search', hash: params.size ? `#${params}` : '', search: '' };
}
