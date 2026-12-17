import { formatPlaybackPosition } from '../../progress/playbackTime';
import { ListPicker } from '../../library/CustomLists';
import { vietnameseStrings as strings } from '../../../strings/vi';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../../components/buttonStyles';
import { useAuth } from '../../auth/AuthContext';
import { Mark, Rating, ResetProgress, Tracking } from '../../library/Controls';
import { videoAvailability } from '../movieAvailability';
import type { MaturityRating, MovieCredit, MovieDetail } from '../moviesApi';
import { MovieStatusBadge, VideoStatusBadge } from './MovieStatusBadges';
import { PosterArt } from './PosterArt';

const MATURITY_DESCRIPTIONS: Record<MaturityRating, string> = {
  P: strings.catalog.allAudiences,
  K: strings.catalog.under13,
  T13: strings.catalog.age13,
  T16: strings.catalog.age16,
  T18: strings.catalog.age18
};

/** Published titles expose the caller's private library controls. */
export function MovieDetails({ movie }: { movie: MovieDetail }) {
  const { user } = useAuth();
  const isAdmin = user?.roles.includes('ROLE_ADMIN') ?? false;
  const availability = videoAvailability(movie.videoStatus);
  const directors = movie.people.filter((credit) => credit.role === 'DIRECTOR');
  const cast = movie.people.filter((credit) => credit.role === 'ACTOR');
  const otherCredits = movie.people.filter((credit) => credit.role === 'UNKNOWN');
  const maturity = movie.maturityRating;

  return (
    <article aria-labelledby="movie-title" className="grid min-w-0 gap-6 grid-cols-1 md:rounded-panel md:border md:border-line md:bg-surface md:p-5 md:grid-cols-[180px_minmax(0,1fr)]">
      <div className="w-32 md:w-full">
        <PosterArt className="rounded-lg" movie={movie} />
      </div>
      <div className="grid min-w-0 grid-cols-1 content-start gap-6 [overflow-wrap:anywhere]">
        <h1 className="text-3xl font-semibold text-text md:text-4xl" id="movie-title">{movie.title}</h1>
        <dl className="grid grid-cols-1 gap-3 text-sm">
          <MetadataField label={strings.viewer.type}>
            {movie.contentType === 'UNKNOWN' ? strings.common.unknown : strings.contentTypes[movie.contentType]}
          </MetadataField>
          <MetadataField label={strings.catalog.releaseYear}>
            {movie.releaseYear === null ? strings.common.unspecified : strings.common.formatYear(movie.releaseYear)}
          </MetadataField>
          <MetadataField label={strings.catalog.maturity}>
            {maturity === null ? strings.catalog.unclassified : maturity === 'UNKNOWN' ? strings.common.unknown : (
              <abbr className="no-underline" title={MATURITY_DESCRIPTIONS[maturity]}>{maturity}</abbr>
            )}
          </MetadataField>
          <MetadataField label={strings.catalog.genres}>{movie.genres.length ? movie.genres.join(' · ') : strings.catalog.genreUnlisted}</MetadataField>
          <MetadataField label={strings.catalog.availability}>
            <div className="flex flex-wrap items-center gap-3">
              <VideoStatusBadge status={movie.videoStatus} />
              {availability.canWatch && movie.status === 'PUBLISHED' && movie.episode ? (
                <Link className={primaryButtonClass} to={`/watch/${movie.episode.id}`}>
                  {movie.playbackProgress?.finished ? strings.viewer.replay : movie.playbackProgress?.currentSeconds
                    ? strings.progress.resumeAt(formatPlaybackPosition(movie.playbackProgress.currentSeconds))
                    : strings.layout.watch}
                </Link>
              ) : null}
            </div>
          </MetadataField>
        </dl>
        {movie.status === 'PUBLISHED' && (
          <div role="group" aria-label={strings.viewer.controls} className="flex flex-wrap items-end gap-3" key={movie.id}>
            <Tracking id={movie.id} status={movie.libraryStatus} />
            {movie.contentType === 'MOVIE' && movie.episode?.videoStatus === 'READY'
              && movie.playbackProgress?.finished && <span>{strings.library.available}</span>}
            <ListPicker title={movie.title} titleId={movie.id} />
            <Rating title={movie.title} id={movie.id} score={movie.userRating} />
            {movie.episode && <Mark episode={movie.episode} completed={!!movie.playbackProgress?.finished} />}
            {movie.playbackProgress && <ResetProgress id={movie.id} title={movie.title} />}
          </div>
        )}
        <section aria-labelledby="movie-description-heading">
          <h2 className="text-lg font-semibold text-white" id="movie-description-heading">{strings.catalog.description}</h2>
          <p className="mt-2 whitespace-pre-line text-slate-300">{movie.description}</p>
        </section>
        <Credits credits={directors} heading={strings.catalog.directors} id="movie-directors-heading" />
        <Credits credits={cast} heading={strings.catalog.cast} id="movie-cast-heading" />
        {otherCredits.length ? <Credits credits={otherCredits} heading={strings.catalog.otherCredits} id="movie-other-credits-heading" /> : null}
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
      ) : <p className="mt-2 text-slate-400">{strings.catalog.unlisted}</p>}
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
      <h2 className="text-lg font-semibold text-white" id="movie-progress-heading">{strings.catalog.playbackProgress}</h2>
      <p className="mt-2 text-slate-300">
        {strings.catalog.seconds(progress.currentSeconds)}
        {progress.durationSeconds === null ? null : <> / {strings.catalog.seconds(progress.durationSeconds)}</>}
        {' · '}{progress.finished ? strings.catalog.completed : strings.catalog.inProgress}
      </p>
      {progress.lastPlayedAt ? (
        <p className="mt-1 text-sm text-slate-400">{strings.catalog.lastPlayed} <time dateTime={progress.lastPlayedAt}>{strings.common.formatDateTime(progress.lastPlayedAt)}</time></p>
      ) : null}
    </section>
  );
}

function MovieAdministration({ movie }: { movie: MovieDetail }) {
  return (
    <section aria-labelledby="movie-admin-heading" className="grid gap-4 rounded-lg border border-slate-700 p-4">
      <h2 className="text-lg font-semibold text-white" id="movie-admin-heading">{strings.catalog.adminSection}</h2>
      {movie.status === 'DRAFT' || movie.status === 'ARCHIVED' ? (
        <p className="rounded-md border border-amber-600/60 bg-amber-950/50 p-3 text-sm text-amber-200" role="note">
          {strings.catalog.hidden(strings.catalogStatuses[movie.status])}
        </p>
      ) : null}
      <dl className="grid grid-cols-1 gap-3 text-sm">
        <MetadataField label={strings.catalog.movieStatus}><MovieStatusBadge status={movie.status} /></MetadataField>
        <MetadataField label={strings.admin.slug}>{movie.slug}</MetadataField>
        <MetadataField label={strings.catalog.videoStatus}>
          {movie.videoStatus === null ? strings.common.none : strings.videoStatuses[movie.videoStatus]}
        </MetadataField>
      </dl>
      <Link className={`${secondaryButtonClass} justify-self-start`} to={`/admin/titles/${movie.id}/edit`}>{strings.catalog.editTitle}</Link>
    </section>
  );
}
