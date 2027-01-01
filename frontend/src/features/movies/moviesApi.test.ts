import { jsonResponse as rawJsonResponse } from '../../test/http';
import { filmEpisodeId, titleFixture, titleJsonResponse as jsonResponse } from '../../test/titleWireFixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import contract from '../../../../docs/architecture/API-CONTRACT.yaml?raw';
import { ApiClient, type AuthenticationSnapshot } from '../../lib/api/client';
import {
  decodeEpisodeSummary,
  getMovie,
  InvalidMovieResponseError,
  listMovies,
  type MovieCredit,
  type MovieDetail,
  movieKeys,
  type MovieSummary,
  type PlaybackProgress,
  UNKNOWN_ENUM_VALUE
} from './moviesApi';

const movie: MovieSummary = {
  id: '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21',
  title: 'The Long Night',
  slug: 'the-long-night',
  description: 'A storm traps a crew at sea.',
  releaseYear: 2019,
  posterUrl: null,
  genres: ['Drama', 'Thriller'],
  status: 'PUBLISHED', contentType: 'MOVIE', partLabel: null,
  videoStatus: null
};

it('reads old episode summaries and optional current durations without progress', () => {
  const episode = { id: filmEpisodeId(movie.id), titleId: movie.id, name: null, ordinal: 1,
    displayLabel: '1', progress: null, videoStatus: 'READY' };
  expect(decodeEpisodeSummary(episode)).toEqual(episode);
  for (const durationSeconds of [null, 1, 10800]) {
    const wire = { ...episode, durationSeconds };
    expect(decodeEpisodeSummary(wire)).toEqual(wire);
  }
  for (const durationSeconds of [0, 1.5, '60', 10801]) {
    expect(decodeEpisodeSummary({ ...episode, durationSeconds })).toBeNull();
  }
});

const pageMeta = { page: 0, size: 20, totalElements: 1, totalPages: 1 };

describe('listMovies', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends an authenticated GET with every query parameter', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [movie], page: pageMeta }));

    const result = await listMovies(apiClient(), {
      page: 2,
      size: 20,
      genre: 'Sci-Fi & Fantasy',
      year: 1999,
      sort: 'title'
    });

    const [input, init] = fetchMock.mock.calls[0];
    const url = new URL(String(input), 'http://localhost');
    expect(url.pathname).toBe('/api/v1/titles');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      page: '2',
      size: '20',
      genre: 'Sci-Fi & Fantasy',
      year: '1999',
      sort: 'title'
    });
    expect(init?.method).toBeUndefined();
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
    expect(result).toEqual({ items: [movie], page: pageMeta });
  });

  it('leaves out genre and year when they are not filtered', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [], page: { ...pageMeta, totalElements: 0, totalPages: 0 } }));

    await listMovies(apiClient(), { page: 0, size: 20, genre: null, year: null, sort: 'latest' });

    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({ page: '0', size: '20', sort: 'latest' });
  });

  it.each(rejectedResponses())('rejects a response with %s', async (_label, body) => {
    fetchMock.mockResolvedValue(rawJsonResponse(body));

    await expect(listMovies(apiClient(), {
      page: 0,
      size: 20,
      genre: null,
      year: null,
      sort: 'latest'
    })).rejects.toBeInstanceOf(InvalidMovieResponseError);
  });

  it('has a wrong-type value for every required field of the contract', () => {
    expect(Object.keys(WRONG_SUMMARY_VALUES).sort()).toEqual([...contractRequired('TitleSummary')].sort());
    expect(contractRequired('PageMeta')).toEqual(['page', 'size', 'totalElements', 'totalPages']);
  });

  it('accepts every nullable field as null', async () => {
    const nullable = { ...movie, releaseYear: null, posterUrl: null, videoStatus: null };
    fetchMock.mockResolvedValue(jsonResponse({ items: [nullable], page: pageMeta }));

    const result = await listMovies(apiClient(), { page: 0, size: 20, genre: null, year: null, sort: 'latest' });

    expect(result.items).toEqual([nullable]);
  });

  it('decodes unknown status values to the UNKNOWN sentinel and keeps known ones', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      items: [
        { ...movie, status: 'SCHEDULED', videoStatus: 'TRANSCODING_V2' },
        { ...movie, status: 'ARCHIVED', contentType: 'MOVIE', videoStatus: 'READY' }
      ],
      page: { ...pageMeta, totalElements: 2 }
    }));

    const result = await listMovies(apiClient(), {
      page: 0,
      size: 20,
      genre: null,
      year: null,
      sort: 'latest'
    });

    expect(UNKNOWN_ENUM_VALUE).toBe('UNKNOWN');
    expect(result.items.map(({ status, videoStatus }) => [status, videoStatus])).toEqual([
      ['UNKNOWN', 'UNKNOWN'],
      ['ARCHIVED', 'READY']
    ]);
  });
});

const detail: MovieDetail = {
  ...movie,
  episode: null,
  maturityRating: 'T16',
  people: [
    { personId: '0b8f3a52-6a3e-4d0c-9a4b-3f2e1d0c9b8a', name: 'Trần Anh Hùng', role: 'DIRECTOR' },
    { personId: '1c9e4b63-7b4f-4e1d-8b5c-4a3f2e1d0c9b', name: 'Đỗ Thị Hải Yến', role: 'ACTOR' }
  ],
  userRating: 4,
  libraryStatus: 'PLANNING',
  playbackProgress: {
    episodeId: filmEpisodeId(movie.id),
    currentSeconds: 754,
    durationSeconds: 5400,
    finished: false,
    lastPlayedAt: '2026-10-27T09:15:00Z'
  }
};

describe('getMovie', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([1, 8.7, 10])('accepts personal score %s with the previous summary', async (userRating) => {
    fetchMock.mockResolvedValue(jsonResponse({ ...detail, averageRating: null, userRating }));
    const result = await getMovie(apiClient(), movie.id);
    expect(result.userRating).toBe(userRating);
    expect(result).not.toHaveProperty('averageRating');
  });

  it('sends an authenticated GET for the movie and decodes every field', async () => {
    fetchMock.mockResolvedValue(jsonResponse(detail));

    const result = await getMovie(apiClient(), movie.id);

    const [input, init] = fetchMock.mock.calls[0];
    expect(new URL(String(input), 'http://localhost').pathname).toBe(`/api/v1/titles/${movie.id}`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token');
    expect(result).toEqual({
      ...detail,
      expectedEpisodeCount: null, completedPlayableEpisodeCount: 0, episodeCount: 1, playableEpisodeCount: 0,
      episode: {
        id: filmEpisodeId(movie.id), titleId: movie.id, ordinal: 1, displayLabel: '1', name: null,
        videoStatus: null, progress: detail.playbackProgress
      }
    });
  });

  it('reads an omitted or null playbackProgress, and omitted progress fields, as absent', async () => {
    const { playbackProgress: _omitted, ...withoutProgress } = detail;
    fetchMock.mockResolvedValueOnce(jsonResponse(withoutProgress));
    expect((await getMovie(apiClient(), movie.id)).playbackProgress).toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ ...detail, playbackProgress: null }));
    expect((await getMovie(apiClient(), movie.id)).playbackProgress).toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({
      ...detail,
      playbackProgress: { episodeId: filmEpisodeId(movie.id), currentSeconds: 0, finished: true }
    }));
    expect((await getMovie(apiClient(), movie.id)).playbackProgress).toEqual({
      episodeId: filmEpisodeId(movie.id),
      currentSeconds: 0,
      durationSeconds: null,
      finished: true,
      lastPlayedAt: null
    });
  });

  it('accepts the nullable detail fields as null', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...detail, maturityRating: null, userRating: null, people: [] }));

    const result = await getMovie(apiClient(), movie.id);

    expect(result).toMatchObject({ maturityRating: null, userRating: null, people: [] });
  });

  it('decodes unknown maturity ratings and credit roles to the UNKNOWN sentinel', async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      ...detail,
      maturityRating: 'C',
      people: [{ ...detail.people[0], role: 'WRITER' }, detail.people[1]]
    }));

    const result = await getMovie(apiClient(), movie.id);

    expect(result.maturityRating).toBe(UNKNOWN_ENUM_VALUE);
    expect(result.people.map((credit) => credit.role)).toEqual([UNKNOWN_ENUM_VALUE, 'ACTOR']);
  });

  it.each(rejectedDetails())('rejects a detail response with %s', async (_label, body) => {
    fetchMock.mockResolvedValue(rawJsonResponse(body));

    const request = getMovie(apiClient(), movie.id);

    await expect(request).rejects.toBeInstanceOf(InvalidMovieResponseError);
    await expect(request).rejects.toThrow('Server returned an invalid movie');
  });

  it('has a wrong-type value for every required field of the contract', () => {
    expect(Object.keys(WRONG_DETAIL_VALUES).sort()).toEqual(detailRequired().sort());
    expect(Object.keys(WRONG_CREDIT_VALUES).sort()).toEqual(contractRequired('MovieCredit').sort());
    expect(Object.keys(WRONG_PROGRESS_VALUES).sort()).toEqual(contractRequired('ProgressResponse').sort());
  });
});

describe('movieKeys', () => {
  it('nests every list and detail key under the shared movies key', () => {
    const query = { page: 1, size: 20, genre: 'Drama', year: null, sort: 'latest' as const };
    expect(movieKeys.list(query)).toEqual(['movies', 'list', query]);
    expect(movieKeys.list(query).slice(0, 1)).toEqual(movieKeys.all);
    expect(movieKeys.detail(movie.id)).toEqual(['movies', 'detail', movie.id]);
  });
});

// A value of the wrong type for each required field the detail adds to MovieSummary.
const WRONG_DETAIL_VALUES: Partial<Record<keyof MovieDetail, unknown>> = {
  maturityRating: 16,
  people: 'cast',
  userRating: '4',
  expectedEpisodeCount: 0,
  libraryStatus: true
};

const WRONG_CREDIT_VALUES: Partial<Record<keyof MovieCredit, unknown>> = {
  personId: 7,
  name: null,
  role: 1
};

const WRONG_PROGRESS_VALUES: Partial<Record<keyof PlaybackProgress, unknown>> = {
  episodeId: 'not-a-uuid',
  currentSeconds: -1,
  finished: 'no'
};

function rejectedDetails(): Array<[string, unknown]> {
  const progress = detail.playbackProgress as PlaybackProgress;
  const wire = { ...titleFixture(detail), episode: {
    id: filmEpisodeId(movie.id), titleId: movie.id, ordinal: 1, displayLabel: '1', name: null, videoStatus: null,
    progress
  } };
  const withProgress = (value: unknown) => ({ ...wire, episode: { ...wire.episode, progress: value } });
  const rows: Array<[string, unknown]> = [
    ['a body that is not an object', [wire]],
    ['a summary field of the wrong type', { ...wire, title: 1 }],
    ['an upper-case id', { ...wire, id: movie.id.toUpperCase() }],
    ['a rating below 1', { ...wire, userRating: 0 }],
    ['a rating above 10', { ...wire, userRating: 10.1 }],
    ['a rating between tenths', { ...wire, userRating: 8.55 }],
    ['a credit that is not an object', { ...wire, people: ['Trần Anh Hùng'] }],
    ['a credit with a non-canonical personId', { ...wire, people: [{ ...detail.people[0], personId: '../admin' }] }],
    ['missing personal count', { ...wire, completedPlayableEpisodeCount: undefined }],
    ['more completions than playable', { ...wire, completedPlayableEpisodeCount: 2 }],
    ['a missing film episode', { ...wire, episode: undefined }],
    ['progress belonging to another episode', withProgress({ ...progress, episodeId: detail.people[0].personId })],
    ['progress that is not an object', withProgress(754)],
    ['a fractional progress position', withProgress({ ...progress, currentSeconds: 1.5 })],
    ['a string progress duration', withProgress({ ...progress, durationSeconds: '5400' })],
    ['a numeric lastPlayedAt', withProgress({ ...progress, lastPlayedAt: 5 })]
  ];
  for (const field of detailRequired()) {
    const { [field]: _omitted, ...withoutField } = wire as Record<string, unknown>;
    rows.push([`TitleDetail.${field} missing`, withoutField]);
    rows.push([`TitleDetail.${field} of the wrong type`, { ...wire, [field]: WRONG_DETAIL_VALUES[field as keyof MovieDetail] }]);
  }
  for (const field of contractRequired('MovieCredit')) {
    const { [field]: _omitted, ...withoutField } = detail.people[0] as unknown as Record<string, unknown>;
    rows.push([`MovieCredit.${field} missing`, { ...wire, people: [withoutField] }]);
    rows.push([
      `MovieCredit.${field} of the wrong type`,
      { ...wire, people: [{ ...detail.people[0], [field]: WRONG_CREDIT_VALUES[field as keyof MovieCredit] }] }
    ]);
  }
  for (const field of contractRequired('ProgressResponse')) {
    const { [field]: _omitted, ...withoutField } = progress as unknown as Record<string, unknown>;
    rows.push([`ProgressResponse.${field} missing`, withProgress(withoutField)]);
    rows.push([
      `ProgressResponse.${field} of the wrong type`,
      withProgress({ ...progress, [field]: WRONG_PROGRESS_VALUES[field as keyof PlaybackProgress] })
    ]);
  }
  return rows;
}

const WRONG_SUMMARY_VALUES: Record<string, unknown> = {
  id: 42,
  title: null,
  slug: 7,
  description: ['text'],
  releaseYear: '2019',
  posterUrl: 1,
  genres: 'Drama',
  status: 1,
  contentType: 123,
  partLabel: 42,
  episodeCount: -1,
  playableEpisodeCount: '1',
  availability: false
};

function rejectedResponses(): Array<[string, unknown]> {
  const wire = titleFixture(movie);
  const rows: Array<[string, unknown]> = [
    ['a body that is not an object', [wire]],
    ['a missing page', { items: [wire] }],
    ['items that are not an array', { items: null, page: pageMeta }],
    ['an item that is not an object', { items: ['movie'], page: pageMeta }],
    ['genres that are not strings', { items: [{ ...wire, genres: [1] }], page: pageMeta }],
    ['a fractional release year', { items: [{ ...wire, releaseYear: 1999.5 }], page: pageMeta }],
    ['too many playable episodes', { items: [{ ...wire, episodeCount: 1, playableEpisodeCount: 2 }], page: pageMeta }]
  ];
  for (const field of contractRequired('TitleSummary')) {
    const { [field]: _omitted, ...withoutField } = wire as Record<string, unknown>;
    rows.push([`TitleSummary.${field} missing`, { items: [withoutField], page: pageMeta }]);
    rows.push([
      `TitleSummary.${field} of the wrong type`,
      { items: [{ ...wire, [field]: WRONG_SUMMARY_VALUES[field] }], page: pageMeta }
    ]);
  }
  for (const id of ['not-a-uuid', '../admin', movie.id.toUpperCase(), `${movie.id}/edit`, `${movie.id}?x`, '']) {
    rows.push([`a non-canonical id ${JSON.stringify(id)}`, { items: [{ ...wire, id }], page: pageMeta }]);
  }
  for (const field of contractRequired('PageMeta')) {
    const { [field]: _omitted, ...withoutField } = pageMeta as Record<string, number>;
    rows.push([`PageMeta.${field} missing`, { items: [], page: withoutField }]);
    for (const value of [-1, 1.5, '1', null]) {
      rows.push([`PageMeta.${field} = ${JSON.stringify(value)}`, { items: [], page: { ...pageMeta, [field]: value } }]);
    }
  }
  return rows;
}

/** Follow the shared viewer field sets, keeping each required list inside its own schema. */
function contractRequired(schema: string): string[] {
  const source = contract.replace(/\r\n/g, '\n').split('\n    ' + schema + ':\n')[1]?.split(/\n {4}\w+:\n/)[0];
  if (!source) throw new Error('Missing contract schema ' + schema);
  const inherited = [...source.matchAll(/^ {8}- \$ref: "#\/components\/schemas\/(\w+)"$/gm)]
    .flatMap(match => contractRequired(match[1]));
  const fields = [...source.matchAll(/^ {6}(?: {4})?required: \[([^\]]*)\]/gm)]
    .flatMap(match => match[1].split(',').map(field => field.trim()));
  if (!inherited.length && !fields.length) throw new Error('Missing required list for ' + schema);
  return [...inherited, ...fields];
}

function detailRequired() {
  const summary = new Set(contractRequired('TitleSummary'));
  const detail = contractRequired('TitleDetail');
  if (![...summary].every(key => detail.includes(key))) throw new Error('Incomplete TitleDetail contract');
  return detail.filter(key => !summary.has(key));
}

function apiClient(): ApiClient {
  return new ApiClient('/api/v1', {
    getAuthenticationSnapshot: (): AuthenticationSnapshot => ({
      userId: 'user-1',
      accessToken: 'access-token',
      generation: 0
    }),
    refreshAccessToken: vi.fn(),
    onAuthenticationFailure: vi.fn()
  });
}
