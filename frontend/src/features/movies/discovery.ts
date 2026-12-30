import { decodeHomeSummary } from './homeMetadata';
import { isCanonicalUuid } from '../../lib/uuid';
import { decodeMovieSummary, type MovieSummary } from './moviesApi';

type Seed = { displayTitle: string; reason: 'RATED' | 'WATCHED' };
type Card = { movie: MovieSummary; next: boolean; genres: string[]; people: string[] };
export type Shelf = { seed?: Seed; cards: Card[] };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function names(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 2 && value.every(name => typeof name === 'string');
}

function decodeCard(item: unknown, personal: boolean): Card {
  if (!record(item) || !record(item.reasons)) throw new Error('Invalid discovery item');
  const movie = personal ? decodeHomeSummary(item.title) : decodeMovieSummary(item.title);
  const { genres, people } = item.reasons;
  const next = personal && item.kind === 'NEXT_PART';
  if (!movie || movie.status !== 'PUBLISHED' || movie.videoStatus !== 'READY'
    || (personal && !next && item.kind !== 'SIMILAR')
    || !names(genres) || !names(people) || (next ? genres.length + people.length !== 0 : !genres.length)) {
    throw new Error('Invalid discovery card');
  }
  return { movie, next, genres, people };
}

export function decodeShelf(value: unknown, personal: boolean, withdrawn?: ReadonlySet<string>): Shelf {
  if (!record(value) || !Array.isArray(value.items) || value.items.length > (personal ? 12 : 20)) {
    throw new Error('Invalid discovery response');
  }
  const cards = value.items.map(item => decodeCard(item, personal))
    .filter(card => !personal || !withdrawn?.has(card.movie.id));
  if (!personal || !cards.length) return { cards };
  const seed = value.seed;
  if (seed === null || (cards.length < 3 && !cards.some(card => card.next))) return { cards: [] };
  if (!record(seed) || !isCanonicalUuid(seed.titleId) || typeof seed.displayTitle !== 'string'
    || (seed.reason !== 'RATED' && seed.reason !== 'WATCHED')) {
    throw new Error('Invalid recommendation seed');
  }
  if (withdrawn?.has(seed.titleId)) return { cards: [] };
  return { cards, seed: { displayTitle: seed.displayTitle, reason: seed.reason } };
}
