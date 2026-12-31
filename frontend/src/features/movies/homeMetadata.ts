import { editorial } from '../../strings/editorial';
import { decodeMovieSummary, type MovieSummary } from './moviesApi';

// Keep the visible episode count only on Home, after validating the complete TitleSummary.
export function decodeHomeSummary(value: unknown) {
  const title = decodeMovieSummary(value);
  return title ? { ...title, episodeCount: (value as { episodeCount: number }).episodeCount } : null;
}

export function homeTitle({ title, partLabel }: MovieSummary) {
  return partLabel && partLabel !== title ? title + ' ' + partLabel : title;
}

export function homeMetadata(movie: MovieSummary, showPart = true) {
  const part = showPart && movie.partLabel !== movie.title && movie.partLabel;
  const count = movie.contentType !== 'MOVIE' && movie.episodeCount ? editorial.episodes(movie.episodeCount) : null;
  return [part, movie.releaseYear, count].filter(Boolean).join(' · ');
}
