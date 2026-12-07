import { vi } from '../../../strings/vi';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../../components/buttonStyles';
import { useAuth } from '../../auth/AuthContext';
import { videoAvailability } from '../movieAvailability';
import type { MaturityRating, MovieCredit, MovieDetail } from '../moviesApi';
import { MovieStatusBadge, VideoStatusBadge } from './MovieStatusBadges';
import { PosterArt } from './PosterArt';

const MATURITY_DESCRIPTIONS: Record<MaturityRating, string> = {
  P: vi.catalog.allAudiences,
  K: vi.catalog.under13,
  T13: vi.catalog.age13,
  T16: vi.catalog.age16,
  T18: vi.catalog.age18
};

/** Read-only metadata. Editing, ratings, watchlist changes and playback belong to later issues. */
export function MovieDetails({ movie }: { movie: MovieDetail }) {
  const { user } = useAuth();
  const isAdmin = user?.roles.includes('ROLE_ADMIN') ?? false;
  const availability = videoAvailability(movie.videoStatus);
  const directors = movie.people.filter((credit) => credit.role === 'DIRECTOR');
  const cast = movie.people.filter((credit) => credit.role === 'ACTOR');
  const otherCredits = movie.people.filter((credit) => credit.role === 'UNKNOWN');
  const maturity = movie.maturityRating;

  return (
    <article aria-labelledby="movie-title" className="grid min-w-0 gap-6 md:grid-cols-3">
      <div className="w-3/5 max-w-sm md:w-full">
        <PosterArt className="rounded-lg" movie={movie} />
      </div>
      <div className="grid min-w-0 content-start gap-6 break-words md:col-span-2">
        <h1 className="text-3xl font-semibold text-white" id="movie-title">{movie.title}</h1>
        <dl className="grid gap-3 text-sm">
          <MetadataField label={vi.catalog.releaseYear}>
            {movie.releaseYear === null ? vi.common.unspecified : vi.common.formatYear(movie.releaseYear)}
          </MetadataField>
          <MetadataField label={vi.catalog.maturity}>
            {maturity === null ? vi.catalog.unclassified : maturity === 'UNKNOWN' ? vi.common.unknown : (
              <abbr className="no-underline" title={MATURITY_DESCRIPTIONS[maturity]}>{maturity}</abbr>
            )}
          </MetadataField>
          <MetadataField label={vi.catalog.genres}>{movie.genres.length ? movie.genres.join(' · ') : vi.catalog.genreUnlisted}</MetadataField>
          <MetadataField label={vi.catalog.availability}>
            <div className="flex flex-wrap items-center gap-3">
              <VideoStatusBadge status={movie.videoStatus} />
              {availability.canWatch && movie.status === 'PUBLISHED' && movie.episode ? (
                <Link className={primaryButtonClass} to={`/watch/${movie.episode.id}`}>{vi.layout.watch}</Link>
              ) : null}
            </div>
          </MetadataField>
          <MetadataField label={vi.catalog.averageRating}>
            {movie.averageRating === null ? vi.catalog.noRatings : vi.catalog.rating(movie.averageRating)}
          </MetadataField>
        </dl>
        <section aria-labelledby="movie-description-heading">
          <h2 className="text-lg font-semibold text-white" id="movie-description-heading">{vi.catalog.description}</h2>
          <p className="mt-2 whitespace-pre-line text-slate-300">{movie.description}</p>
        </section>
        <Credits credits={directors} heading={vi.catalog.directors} id="movie-directors-heading" />
        <Credits credits={cast} heading={vi.catalog.cast} id="movie-cast-heading" />
        {otherCredits.length ? <Credits credits={otherCredits} heading={vi.catalog.otherCredits} id="movie-other-credits-heading" /> : null}
        {movie.userRating !== null || movie.inWatchlist ? (
          <dl className="grid gap-3 text-sm">
            {movie.userRating !== null ? <MetadataField label={vi.catalog.yourRating}>{vi.catalog.rating(movie.userRating)}</MetadataField> : null}
            {movie.inWatchlist ? <MetadataField label={vi.catalog.watchlist}>{vi.catalog.inWatchlist}</MetadataField> : null}
          </dl>
        ) : null}
        {movie.playbackProgress ? <PlaybackProgress movie={movie} /> : null}
        {isAdmin ? <MovieAdministration movie={movie} /> : null}
      </div>
    </article>
  );
}

function MetadataField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-medium text-slate-400">{label}</dt>
      <dd className="mt-1 text-slate-100">{children}</dd>
    </div>
  );
}

function Credits({ credits, heading, id }: { credits: MovieCredit[]; heading: string; id: string }) {
  return (
    <section aria-labelledby={id}>
      <h2 className="text-lg font-semibold text-white" id={id}>{heading}</h2>
      {credits.length ? (
        <ul className="mt-2 space-y-1 text-slate-300">
          {credits.map((credit, index) => <li key={`${index}-${credit.personId}`}>{credit.name}</li>)}
        </ul>
      ) : <p className="mt-2 text-slate-400">{vi.catalog.unlisted}</p>}
    </section>
  );
}

function PlaybackProgress({ movie }: { movie: MovieDetail }) {
  const progress = movie.playbackProgress;
  if (!progress) {
    return null;
  }
  return (
    <section aria-labelledby="movie-progress-heading">
      <h2 className="text-lg font-semibold text-white" id="movie-progress-heading">{vi.catalog.playbackProgress}</h2>
      <p className="mt-2 text-slate-300">
        {vi.catalog.seconds(progress.currentSeconds)}
        {progress.durationSeconds === null ? null : <> / {vi.catalog.seconds(progress.durationSeconds)}</>}
        {' · '}{progress.finished ? vi.catalog.completed : vi.catalog.inProgress}
      </p>
      {progress.lastPlayedAt ? (
        <p className="mt-1 text-sm text-slate-400">{vi.catalog.lastPlayed} <time dateTime={progress.lastPlayedAt}>{vi.common.formatDateTime(progress.lastPlayedAt)}</time></p>
      ) : null}
    </section>
  );
}

function MovieAdministration({ movie }: { movie: MovieDetail }) {
  return (
    <section aria-labelledby="movie-admin-heading" className="grid gap-4 rounded-lg border border-slate-700 p-4">
      <h2 className="text-lg font-semibold text-white" id="movie-admin-heading">{vi.catalog.adminSection}</h2>
      {movie.status === 'DRAFT' || movie.status === 'ARCHIVED' ? (
        <p className="rounded-md border border-amber-600/60 bg-amber-950/50 p-3 text-sm text-amber-200" role="note">
          {vi.catalog.hidden(vi.catalogStatuses[movie.status])}
        </p>
      ) : null}
      <dl className="grid gap-3 text-sm">
        <MetadataField label={vi.catalog.movieStatus}><MovieStatusBadge status={movie.status} /></MetadataField>
        <MetadataField label={vi.admin.slug}>{movie.slug}</MetadataField>
        <MetadataField label={vi.catalog.videoStatus}>{movie.videoStatus === null ? vi.common.none : vi.videoStatuses[movie.videoStatus]}</MetadataField>
      </dl>
      <Link className={`${secondaryButtonClass} justify-self-start`} to={`/admin/titles/${movie.id}/edit`}>{vi.catalog.editTitle}</Link>
    </section>
  );
}
