import { describe, expect, it } from 'vitest';
import { applied, requireAnime } from './viewer';

const anime = 'fbaa125d-58c0-44c5-a669-2968bf40bc2d';
const topic = 'c8f82c2a-81fe-4313-856a-d54d488da371';
const genres = Array.from({ length: 20 }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));

function bookmark(requiredGenreId: string, ids: string[], genreMode = 'OR') {
  const query = new URLSearchParams({ requiredGenreId, genreMode });
  for (const id of ids) query.append('genreId', id);
  return applied(query.toString(), false);
}

describe('Anime intersections with bookmarked genre filters', () => {
  it('recognizes an uppercase Anime UUID and preserves an unrelated OR group', () => {
    const group = genres.slice(0, 2);
    const params = bookmark(anime.toUpperCase(), group);
    expect(requireAnime(params, anime)).toBe(true);
    expect(params.get('requiredGenreId')).toBe(anime);
    expect(params.get('genreMode')).toBe('OR');
    expect(params.getAll('genreId')).toEqual(group);
  });

  it('recognizes the topic inside a mixed-case OR group', () => {
    const params = bookmark(topic, [topic.toUpperCase(), genres[0]]);
    expect(requireAnime(params, anime)).toBe(true);
    expect(params.getAll('genreId')).toEqual([topic]);
    expect(params.has('genreMode')).toBe(false);
  });

  it('treats repeated UUIDs as one choice in a valid OR group', () => {
    const params = bookmark(topic, [genres[0], genres[0]]);
    expect(requireAnime(params, anime)).toBe(true);
    expect(params.getAll('genreId')).toEqual([genres[0], topic]);
    expect(params.has('genreMode')).toBe(false);
  });

  it('uses the required slot for Anime when the AND list is full', () => {
    const params = bookmark(topic, [anime, ...genres.slice(1)], 'AND');
    expect(requireAnime(params, anime)).toBe(true);
    expect(params.get('requiredGenreId')).toBe(anime);
    expect(params.getAll('genreId')).toEqual([...genres.slice(1), topic]);
    expect(requireAnime(bookmark(topic, genres, 'AND'), anime)).toBe(false);
  });

  it('keeps the raw input limit before deduplication', () => {
    const params = bookmark(topic, Array(21).fill(anime));
    expect(params.getAll('genreId')).toHaveLength(21);
    expect(requireAnime(params, anime)).toBe(false);
  });
});
