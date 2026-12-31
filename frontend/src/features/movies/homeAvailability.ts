import { isCanonicalUuid } from '../../lib/uuid';
import type { MovieSummary } from './moviesApi';
import { decodeHomeSummary } from './homeMetadata';

export type AvailabilityTab = 'added' | 'episodes';
type Episode = { episodeId: string; displayLabel: string };
type Card = { movie: MovieSummary; episodes: Episode[]; remaining: number };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function episode(value: unknown): value is Episode {
  return record(value) && isCanonicalUuid(value.episodeId)
    && typeof value.displayLabel === 'string' && value.displayLabel.trim().length > 0;
}

export function decodeAvailability(value: unknown, tab: AvailabilityTab): Card[] {
  if (!record(value) || !Array.isArray(value.items) || value.items.length > 12) {
    throw new Error('Invalid availability response');
  }
  return value.items.map((item: unknown) => {
    if (!record(item)) throw new Error('Invalid availability item');
    const movie = decodeHomeSummary(item.title);
    const { episodes, remainingEpisodeCount: remaining } = item;
    if (!movie || movie.status !== 'PUBLISHED' || movie.videoStatus !== 'READY'
      || !Array.isArray(episodes) || episodes.length > 3 || !episodes.every(episode)
      || typeof remaining !== 'number' || !Number.isSafeInteger(remaining) || remaining < 0
      || (remaining > 0 && episodes.length !== 3)
      || (tab === 'added' ? episodes.length !== 0
        : !episodes.length || movie.contentType === 'MOVIE' || movie.contentType === 'UNKNOWN')) {
      throw new Error('Invalid availability card');
    }
    return { movie, episodes, remaining };
  });
}
