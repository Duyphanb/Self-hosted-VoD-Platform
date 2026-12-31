import { decodeHomeSummary } from './homeMetadata';
import { isCanonicalUuid } from '../../lib/uuid';
import { decodeMovieSummary, type MovieSummary } from './moviesApi';

type Seed = { titleId: string; displayTitle: string; reason: 'RATED' | 'WATCHED' };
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
  const cards = value.items.map(item => decodeCard(item, personal));
  if (!personal || !cards.length) return visibleShelf({ cards }, withdrawn);
  const seed = value.seed;
  if (seed === null) return { cards: [] };
  if (!record(seed) || !isCanonicalUuid(seed.titleId) || typeof seed.displayTitle !== 'string'
    || (seed.reason !== 'RATED' && seed.reason !== 'WATCHED')) {
    throw new Error('Invalid recommendation seed');
  }
  return visibleShelf({ cards, seed: {
    titleId: seed.titleId, displayTitle: seed.displayTitle, reason: seed.reason
  } }, withdrawn);
}

export function visibleShelf(shelf: Shelf, withdrawn?: ReadonlySet<string>): Shelf {
  const { seed } = shelf;
  if (seed && withdrawn?.has(seed.titleId)) return { cards: [] };
  const cards = withdrawn?.size ? shelf.cards.filter(card => !withdrawn.has(card.movie.id)) : shelf.cards;
  if (!seed) return { cards };
  return cards.length >= 3 || cards.some(card => card.next) ? { cards, seed } : { cards: [] };
}
