import type { RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { workspace as t } from '../../../strings/adminWorkspace';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { adminTitleNavigation } from '../adminMovieNavigation';
import type { MovieDetail } from '../moviesApi';
import { queue } from '../../../strings/encoding';
import { studio } from '../../../strings/encodingStudio';
import { queueLink } from '../encodingQueue';
import { AdminPoster } from './AdminPoster';
import { MovieStatusBadge } from './MovieStatusBadges';

export function AdminTitleHeader({ movie, section, heading }: {
  movie: MovieDetail; section: 'edit' | 'episodes' | 'video' | 'batch'; heading?: RefObject<HTMLHeadingElement>;
}) {
  const { origin, back } = adminTitleNavigation(useLocation().state, movie.franchise?.id);
  const path = '/admin/titles/' + movie.id;
  const edit = path + '/edit';
  return <header className="grid min-w-0 grid-cols-1 gap-4">
    <Link to={back}
        className="inline-flex min-h-8 w-fit items-center gap-2 text-sm text-text-muted hover:text-accent hover:underline">
      <span aria-hidden="true">← </span>{origin.series ? t.backSeries : t.back}
    </Link>
    <div className="flex items-center gap-4">
      <AdminPoster movie={movie} size="large" />
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
          <MovieStatusBadge status={movie.status} />
          <span>{strings.admin.uploadParentDetails(movie)}</span>
          {movie.partLabel && <span>{movie.partLabel}</span>}
        </div>
        <h1 ref={heading} tabIndex={-1} className="font-bold tracking-tight">{movie.title}</h1>
      </div>
    </div>
    <nav aria-label={t.sections} className="admin-tabs flex flex-wrap gap-1 border-b border-line pb-3">
      <Link state={origin} to={edit} aria-current={section === 'edit' ? 'page' : undefined}>{t.info}</Link>
      <Link state={origin} to={path + '/episodes'} aria-current={section === 'episodes' ? 'page' : undefined}>
        {movie.contentType === 'MOVIE' ? t.video : <>{t.episodes}
          <span className="ml-2 text-text-muted" aria-hidden="true">{movie.episodeCount}</span>
        </>}
      </Link>
      <Link state={origin} to={queueLink(movie.id)}>{queue.heading}</Link>
      <Link state={origin} to={edit + '#title-art'}>{t.art}</Link>
      <Link state={origin} to={edit + '#credits'}>{strings.catalog.formCredits}</Link>
      {(section === 'video' || section === 'batch') && <span aria-current="page"
        className="rounded-control px-3 py-2 text-sm">{section === 'batch' ? studio.batch : t.files}</span>}
    </nav>
  </header>;
}
