import type { MovieDetail, MovieSummary, PlaybackProgress } from '../features/movies/moviesApi';
import { jsonResponse } from './http';

/**
 * The film episode's own UUID. ADR-013 D2 gives every episode a new UUID, so a fixture that reused the title's
 * ID would let a title ID passed where an episode ID is expected pass every test by coincidence.
 */
export function filmEpisodeId(titleId: string): string {
  const firstDigit = titleId.startsWith('e') ? 'f' : 'e';
  return firstDigit + titleId.slice(1);
}

function episode(title: MovieSummary, progress: PlaybackProgress | null) {
  return {
    id: filmEpisodeId(title.id),
    titleId: title.id,
    ordinal: 1,
    displayLabel: '1',
    name: null,
    videoStatus: title.videoStatus,
    progress
  };
}

export function titleFixture(title: MovieSummary | MovieDetail) {
  const availability = title.videoStatus === 'READY' ? 'PLAYABLE'
    : title.videoStatus === 'UPLOADED' || title.videoStatus === 'QUEUED' || title.videoStatus === 'PROCESSING'
      ? 'PROCESSING' : title.videoStatus === null || title.videoStatus === 'FAILED' ? 'UNAVAILABLE' : title.videoStatus;
  const base = {
    ...title,
    contentType: title.contentType ?? 'MOVIE',
    partLabel: null,
    episodeCount: 1,
    playableEpisodeCount: availability === 'PLAYABLE' ? 1 : 0,
    availability
  };
  return 'maturityRating' in title
    ? { ...base, expectedEpisodeCount: title.expectedEpisodeCount ?? null,
      completedPlayableEpisodeCount: title.completedPlayableEpisodeCount ?? 0,
      episode: title.episode ?? episode(title, title.playbackProgress ?? null) }
    : base;
}

export function episodeFixture(title: MovieDetail) {
  return { title: titleFixture(title), episode: episode(title, title.playbackProgress), synopsis: null };
}

export function continueFixture(movie: MovieSummary, progress: PlaybackProgress) {
  return { kind: 'RESUME', title: titleFixture(movie), episode: episode(movie, progress), progress };
}

export function titlePayloadFixture(value: unknown): unknown {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if ('items' in value && Array.isArray(value.items)) {
    return { ...value, items: value.items.map(titlePayloadFixture) };
  }
  if ('id' in value && 'title' in value && 'genres' in value && 'videoStatus' in value && !('episodeCount' in value)) {
    return titleFixture(value as MovieSummary | MovieDetail);
  }
  return value;
}

export function titleJsonResponse(body: unknown, status = 200): Response {
  return jsonResponse(titlePayloadFixture(body), status);
}

export function episodeJsonResponse(body: unknown, status = 200): Response {
  const isFilmDetail = body !== null && typeof body === 'object' && 'playbackProgress' in body
    && !('episodeCount' in body);
  return jsonResponse(isFilmDetail ? episodeFixture(body as MovieDetail) : body, status);
}

export const adminGenres = ['Drama', 'Mystery', 'Comedy'].map((name, index) => ({
  name, id: '27047da8-dad6-4e4d-99de-7275705abec' + index, slug: name.toLowerCase()
}));

export function adminTitleJsonResponse(body: unknown, status = 200): Response {
  const data = titlePayloadFixture(body);
  if (!data || typeof data !== 'object') return jsonResponse(data, status);
  if ('items' in data && Array.isArray(data.items)) {
    return jsonResponse({ ...data, items: data.items.map(row => ({ version: '4', ...row })) }, status);
  }
  if ('genres' in data && Array.isArray(data.genres)) {
    const franchise = 'franchise' in data && data.franchise ? { orderVersion: '8', ...data.franchise } : undefined;
    return jsonResponse({ version: '4', ...data, franchise,
      genres: data.genres.map(name => adminGenres.find(row => row.name === name) ?? name) }, status);
  }
  return jsonResponse(data, status);
}
