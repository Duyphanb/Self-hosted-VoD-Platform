import { CollectionChips } from '../../editorial/Collections';
import { ProtectedImage } from './ProtectedImage';
import { DiscoveryShelf } from './DiscoveryShelf';
import { useEffect, useState } from 'react';
import { EpisodeList, SeriesAction } from '../EpisodeList';
import { FranchiseParts } from '../FranchisePage';
import { formatPlaybackPosition } from '../../progress/playbackTime';
import { More } from '../../library/More';
import { ListPicker } from '../../library/CustomLists';
import { vietnameseStrings as strings } from '../../../strings/vi';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { primaryButtonClass, secondaryButtonClass } from '../../../components/buttonStyles';
import { useAuth } from '../../auth/AuthContext';
import { Action, Mark, Rating, ResetProgress, Tracking } from '../../library/Controls';
import { videoAvailability } from '../movieAvailability';
import type { MaturityRating, MovieCredit, MovieDetail } from '../moviesApi';
import { MovieStatusBadge, VideoStatusBadge } from './MovieStatusBadges';
import { PosterArt } from './PosterArt';
import './movieDetails.css';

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
  const series = movie.contentType !== 'MOVIE';
  const { hash, search, state, key } = useLocation();
  // Replace this entry so a section jump never separates Detail from its Search result.
  const section = (target: string, label: string) =>
    <Link replace to={{ search, hash: target }} state={state}>{label}</Link>;
  useEffect(() => {
    if (!['#phan-heading', '#danh-sach-tap', '#e-kip'].includes(hash)) return;
    const target = document.getElementById(hash.slice(1));
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'start' });
  }, [hash, key, movie.id]);
  const [expanded, expand] = useState(false);

  const hasMetadata = movie.contentType !== 'UNKNOWN' || movie.releaseYear !== null
    || maturity || movie.genres.length > 0 || !series;
  return (
    <article aria-labelledby="movie-title" className="movie-detail">
      <header className="detail-header">
        <div aria-hidden="true" className="detail-backdrop">
          {movie.backdropImage && <ProtectedImage art={movie.backdropImage} />}
        </div>
        <div className="detail-name">
          {movie.partLabel && movie.partLabel !== movie.title &&
            <p className="mb-1 font-semibold text-accent">{movie.partLabel}</p>}
          <h1 className="font-bold leading-tight text-text" id="movie-title">{movie.title}</h1>
        </div>
        {movie.description && <section aria-labelledby="movie-description-heading">
          <h2 className="sr-only" id="movie-description-heading">{strings.catalog.description}</h2>
          <p id="title-description" className={`max-w-prose whitespace-pre-line leading-relaxed text-slate-200
            ${!expanded && movie.description.length > 240 ? 'line-clamp-3' : ''}`}>{movie.description}</p>
          {movie.description.length > 240 && <button type="button" aria-controls="title-description"
            aria-expanded={expanded} className="min-h-9 text-accent underline" onClick={() => expand(!expanded)}>
            {expanded ? strings.series.less : strings.series.more}
          </button>}
        </section>}
        {series ? <SeriesAction movie={movie} controls={hasProgress =>
          <TitleControls movie={movie} hasProgress={hasProgress} />} /> : (
          <div className="relative flex flex-wrap items-center gap-2">
            {availability.canWatch && movie.status === 'PUBLISHED' && movie.episode && (
              <Link className={primaryButtonClass} to={`/watch/${movie.episode.id}`}>
                {movie.playbackProgress?.finished ? strings.viewer.replay : movie.playbackProgress?.currentSeconds
                  ? strings.progress.resumeAt(formatPlaybackPosition(movie.playbackProgress.currentSeconds))
                  : strings.layout.watch}
              </Link>
            )}
            <TitleControls movie={movie} hasProgress={!!movie.playbackProgress} />
          </div>
        )}
        {movie.playbackProgress ? <PlaybackProgress movie={movie} /> : null}

      </header>
      <div className="detail-side">
        <div className="detail-poster">
          <PosterArt className="rounded-lg" showTitle={false} movie={movie} />
        </div>
        {hasMetadata && <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-1">
          {movie.contentType !== 'UNKNOWN' && <MetadataField label={strings.viewer.type}>
            {strings.contentTypes[movie.contentType]}
          </MetadataField>}
          {movie.releaseYear !== null && <MetadataField label={strings.catalog.releaseYear}>
            {strings.common.formatYear(movie.releaseYear)}
          </MetadataField>}
          {maturity && <MetadataField label={strings.catalog.maturity}>
            {maturity === 'UNKNOWN' ? strings.common.unknown
              : <abbr className="no-underline" title={MATURITY_DESCRIPTIONS[maturity]}>{maturity}</abbr>}
          </MetadataField>}
          {!!movie.genres.length && <MetadataField label={strings.catalog.genres}>
            {movie.genres.join(' · ')}
          </MetadataField>}
          {!series && <MetadataField label={strings.catalog.availability}>
            <VideoStatusBadge status={movie.videoStatus} />
          </MetadataField>}
        </dl>}
      </div>
      <div className="detail-sections grid min-w-0 grid-cols-1 gap-6">
        {(movie.franchise || !!movie.people.length) && (
          <nav aria-label={strings.series.sections} className="flex flex-wrap gap-4 text-accent [&_a:hover]:underline
            [&_a:focus-visible]:ring-2 [&_a]:rounded-control [&_a]:py-1">
            {movie.franchise && section('#phan-heading', strings.series.parts)}
            {series && section('#danh-sach-tap', strings.series.episodes)}
            {!!movie.people.length && section('#e-kip', strings.series.credits)}
          </nav>
        )}
        {movie.franchise && <div id="phan-heading" tabIndex={-1} className="scroll-mt-28 min-w-0">
          <FranchiseParts id={movie.franchise.id} current={movie.id} />
        </div>}
        {series && <div id="danh-sach-tap" tabIndex={-1} className="scroll-mt-28 min-w-0">
          <EpisodeList titleId={movie.id} backdrop={movie.backdropImage} />
        </div>}
        {!!movie.people.length && <div id="e-kip" tabIndex={-1} className="scroll-mt-28 flex flex-wrap gap-x-12 gap-y-4 [overflow-wrap:anywhere]">
            <Credits credits={directors} heading={strings.catalog.directors} id="movie-directors-heading" />
            <Credits credits={cast} heading={strings.catalog.cast} id="movie-cast-heading" />
            {otherCredits.length ? <Credits credits={otherCredits} heading={strings.catalog.otherCredits} id="movie-other-credits-heading" /> : null}
        </div>}
        {movie.status === 'PUBLISHED' && <CollectionChips key={movie.id} movie={movie} />}
        {movie.status === 'PUBLISHED' && <DiscoveryShelf titleId={movie.id} />}
        {isAdmin && <MovieAdministration key={movie.id} movie={movie} />}
      </div>
    </article>
  );
}

function TitleControls({ movie, hasProgress }: { movie: MovieDetail; hasProgress: boolean }) {
  if (movie.status !== 'PUBLISHED') return null;
  const film = movie.contentType === 'MOVIE';
  return <div role="group" aria-label={strings.viewer.controls} className="contents" key={movie.id}>
    <Tracking id={movie.id} status={movie.libraryStatus} />
    <ListPicker title={movie.title} titleId={movie.id} />
    <Rating hero title={movie.title} id={movie.id} score={movie.userRating} />
    <More card="detail" label={movie.title}>
      {hasProgress && <ResetProgress id={movie.id} title={movie.title} />}
      <Action destructive label={film ? strings.library.clearTitle : strings.series.clearPart}
        description={[movie.title, strings.library.titleInfo, strings.library.retained].join(' · ')}
        change={{ path: '/me/history/titles/' + movie.id, method: 'DELETE', feedback: strings.library.titleRemoved }} />
    </More>
    {film && movie.episode && <Mark compact episode={movie.episode} completed={!!movie.playbackProgress?.finished} />}
  </div>;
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
  if (!credits.length) return null;
  return (
    <section aria-labelledby={id}>
      <h2 className="text-lg font-semibold text-white" id={id}>{heading}</h2>
      <ul className="mt-2 space-y-1 text-slate-300">
        {credits.map((credit, index) => <li key={`${index}-${credit.personId}`}>{credit.name}</li>)}
      </ul>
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
  const [open, setOpen] = useState(false);
  return (
    <section>
      <h2>
        <button type="button" className="py-2 font-semibold text-text-muted hover:underline"
          aria-expanded={open} aria-controls="title-admin" onClick={() => setOpen(!open)}>
          <span aria-hidden="true">{open ? '▾ ' : '▸ '}</span>{strings.catalog.adminSection}
        </button>
      </h2>
      <div hidden={!open} id="title-admin" className="space-y-4">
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
      </div>
    </section>
  );
}
