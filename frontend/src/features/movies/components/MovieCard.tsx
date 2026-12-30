import { useId } from 'react';
import { withList } from '../../library/listApi';
import { Link, matchPath, useLocation } from 'react-router-dom';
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
  const location = useLocation();
  const metadataId = useId();
  const isSearch = /^\/search\/?$/i.test(location.pathname);
  const params = new URLSearchParams(isSearch ? location.hash.slice(1) : location.search);
  // ADR-013 D15 uses one Browse badge. ADR-015 D1 distinguishes processing from unavailable.
  const badge = !isSearch ? strings.catalog.comingSoon : movie.videoStatus === 'PROCESSING'
    ? strings.catalog.processing : strings.search.noEpisodes;
  const search = withList(new URLSearchParams(), params.get('list')).toString();
  const genres = movie.genres.slice(0, MAX_CARD_GENRES);
  const to = { pathname: movieDetailPath(movie.id), search };
  if (home) return <Link className="home-poster grid grid-cols-1 gap-1 rounded-lg hover:text-accent"
    aria-describedby={reason ? metadataId + ' ' + reason : metadataId}
    aria-label={homeTitle(movie)} to={movieDetailPath(movie.id)}>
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
    <Link className={movieCardClass} to={to}
      state={matchPath('/titles', location.pathname) ? { browseSearch: location.search } : undefined}>
      <PosterArt movie={movie} showTitle={false} />
      {movie.videoStatus !== 'READY' && <span className="px-3 pt-2 text-sm text-accent">{badge}</span>}
      <div className="grid gap-1 p-3">
        <h2 className="line-clamp-2 break-words text-sm font-semibold leading-5 text-white">
          {movie.title}
        </h2>
        {movie.releaseYear !== null ? (
          <p className="text-xs text-slate-300">{strings.common.formatYear(movie.releaseYear)}</p>
        ) : null}
        {genres.length > 0 ? (
          <p className="line-clamp-2 break-words text-xs text-slate-400">{genres.join(' · ')}</p>
        ) : null}
      </div>
    </Link>
  );
}

// The decoder accepts only canonical UUIDs; encoding the segment keeps the path safe regardless.
function movieDetailPath(movieId: string): string {
  return `/titles/${encodeURIComponent(movieId)}`;
}
