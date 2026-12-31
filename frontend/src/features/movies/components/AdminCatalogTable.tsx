import { Link } from 'react-router-dom';
import { workspace as t } from '../../../strings/adminWorkspace';
import { vietnameseStrings as strings } from '../../../strings/vi';
import type { MovieSummary } from '../moviesApi';
import { AdminMovieActions, type MovieActionsProps } from './AdminMovieActions';
import { AdminPoster } from './AdminPoster';
import { MovieStatusBadge, VideoStatusBadge } from './MovieStatusBadges';

export function AdminCatalogTable({ movies, returnTo, onArchive }: Omit<MovieActionsProps, 'movie'> & {
  movies: MovieSummary[];
}) {
  return <table role="table" className="studio-table">
    <caption className="sr-only">{strings.catalog.adminCaption}</caption>
    <thead role="rowgroup">
      <tr role="row">
        {[
          strings.catalog.title, strings.catalog.year, strings.catalog.genres,
          strings.catalog.status, strings.catalog.video, strings.catalog.actions
        ].map(label => (
          <th role="columnheader" key={label} scope="col">
            {label}
          </th>
        ))}
      </tr>
    </thead>
    <tbody role="rowgroup">
      {movies.map((movie) => (
        <tr role="row" key={movie.id}>
          <td role="cell">
            <div className="studio-identity">
              <AdminPoster movie={movie} />
              <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
              <Link className="min-h-6 min-w-6 font-semibold hover:text-accent"
                aria-describedby={'studio-slug-' + movie.id}
                  state={{ returnTo }} to={`/admin/titles/${movie.id}/edit`}>
                  {movie.title}
                </Link>
              <span className="font-mono text-xs text-text-muted" id={'studio-slug-' + movie.id}>{movie.slug}</span>
                {movie.contentType !== 'MOVIE' && <span className="text-sm text-text-muted">
                  {t.total(movie.episodeCount ?? 0)}
                </span>}
              </div>
            </div>
          </td>
          <td role="cell">
            <span className="studio-label">{strings.catalog.yearLabel} </span>
            {movie.releaseYear === null
              ? strings.common.unspecified : strings.common.formatYear(movie.releaseYear)}
          </td>
          <td role="cell">
            <span className="studio-label">{strings.catalog.genreLabel} </span>
            {movie.genres.join(' · ') || strings.catalog.genreUnlisted}
          </td>
          <td role="cell">
            <span className="studio-label">{strings.catalog.statusLabel} </span>
            <MovieStatusBadge compact status={movie.status} />
          </td>
          <td role="cell">
            <span className="studio-label">{strings.catalog.videoLabel} </span>
            <VideoStatusBadge compact status={movie.videoStatus} />
          </td>
          <td role="cell">
            <AdminMovieActions movie={movie} returnTo={returnTo} onArchive={onArchive} />
          </td>
        </tr>
      ))}
    </tbody>
  </table>;
}
