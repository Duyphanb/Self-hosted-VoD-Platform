import { useId } from 'react';
import { useTitleDestination } from '../../search/resultPosition';
import { Link } from 'react-router-dom';
import { vietnameseStrings as strings } from '../../../strings/vi';
import type { MovieSummary } from '../moviesApi';
import { homeMetadata, homeTitle } from '../homeMetadata';
import { PosterArt } from './PosterArt';

const MAX_CARD_GENRES = 2;

/** The frame of every movie card: border, hover state and keyboard focus ring. */
export const movieCardClass = 'flex h-full flex-col overflow-hidden rounded-lg border border-line bg-surface '
  + 'transition hover:border-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 '
  + 'focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950';

/**
 * One link to the movie's detail page holding the poster, title, release year (left out when null)
 * and up to two genres, all as plain text with nothing interactive inside.
 */
export function MovieCard({ movie, listTile, home, reason }: {
  movie: MovieSummary; listTile?: boolean; home?: boolean; reason?: string
}) {
  const { to, state, isSearch } = useTitleDestination(movie.id);
  const metadataId = useId();
  // ADR-013 D15 uses one Browse badge. ADR-015 D1 distinguishes processing from unavailable.
  const badge = !isSearch ? strings.catalog.comingSoon : movie.videoStatus === 'PROCESSING'
    ? strings.catalog.processing : strings.search.noEpisodes;
  const genres = movie.genres.slice(0, MAX_CARD_GENRES);
  if (home) return <Link className="home-poster grid grid-cols-1 gap-1 rounded-lg hover:text-accent"
    aria-describedby={reason ? metadataId + ' ' + reason : metadataId}
    aria-label={homeTitle(movie)} to={to}>
    <div className="relative">
      <PosterArt movie={movie} showTitle={false} className="rounded-lg" />
      {movie.partLabel && movie.partLabel !== movie.title &&
        <span className="part-label" title={movie.partLabel}>{movie.partLabel}</span>}
    </div>
    <strong className="mt-1 truncate" title={movie.title}>{movie.title}</strong>
    <span id={metadataId} className="text-sm text-text-muted">{homeMetadata(movie, false)}</span>
  </Link>;
  if (listTile) return (
    <Link className="viewer-card grid grid-cols-1 gap-2" to={to}>
      <PosterArt movie={movie} showTitle={false} className="rounded-lg border border-line" />
      <strong className="line-clamp-2 leading-5">{movie.title}</strong>
      <span className="line-clamp-2 text-sm text-text-muted">
        {[...genres, movie.releaseYear].filter(Boolean).join(' · ')}
      </span>
    </Link>
  );
  return (
    <Link className="home-poster grid grid-cols-1 gap-2 rounded-lg hover:text-accent" to={to}
      data-result={movie.id} state={state}>
      <div className="relative">
        <PosterArt movie={movie} showTitle={false} className="rounded-lg" />
        {movie.partLabel && movie.partLabel !== movie.title &&
          <span className="part-label" title={movie.partLabel}>{movie.partLabel}</span>}
        {movie.videoStatus !== 'READY' &&
          <span className="absolute inset-x-1 bottom-1 rounded bg-black/90 px-2 py-1 text-xs text-accent">{badge}</span>}
      </div>
      <div className="grid gap-1">
        <h2 className="line-clamp-2 break-words font-semibold leading-5">
          {movie.title}
        </h2>
        {movie.releaseYear !== null ? (
          <p className="text-sm text-text-muted">{strings.common.formatYear(movie.releaseYear)}</p>
        ) : null}
        {genres.length > 0 ? (
          <p className="line-clamp-2 break-words text-sm text-text-muted">{genres.join(' · ')}</p>
        ) : null}
      </div>
    </Link>
  );
}
