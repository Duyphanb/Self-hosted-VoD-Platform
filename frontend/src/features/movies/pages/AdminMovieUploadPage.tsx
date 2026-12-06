import { vi } from '../../../strings/vi';
import { useQuery } from '@tanstack/react-query';
import { ProgressBar } from '../../../components/Primitives';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { primaryButtonClass, secondaryButtonClass } from '../../../components/buttonStyles';
import { ApiRequestError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { getAdminMoviesReturnTo } from '../adminMovieNavigation';
import { UploadExitGuard } from '../components/UploadExitGuard';
import { useAdminMovieDetail } from '../adminMovieQueries';
import { useApiClient } from '../../auth/AuthContext';
import { episodeKey, getAdminEpisode } from '../catalogAdminApi';
import { UNKNOWN_ENUM_VALUE, VIDEO_ASSET_STATUSES, type MovieDetail } from '../moviesApi';
import { MAX_UPLOAD_SIZE_MB } from '../uploadLimits';
import { useVideoUpload } from '../useVideoUpload';
import { VIDEO_FILE_ACCEPT } from '../videoUpload';

const copy = vi.admin;

export function AdminMovieUploadPage() {
  const params = useParams();
  const movieId = (params.movieId ?? '').toLowerCase();
  const episodeId = params.episodeId?.toLowerCase();
  return episodeId
    ? <EpisodeUploadRequest key={`${movieId}/${episodeId}`} movieId={movieId} episodeId={episodeId} />
    : <MovieUploadRequest key={movieId} movieId={movieId} />;
}

function EpisodeUploadRequest({ movieId, episodeId }: { movieId: string; episodeId: string }) {
  const apiClient = useApiClient();
  const valid = isCanonicalUuid(movieId) && isCanonicalUuid(episodeId);
  const returnTo = `/admin/titles/${movieId}/episodes`;
  const episode = useQuery({
    queryKey: [...episodeKey, 'upload', episodeId],
    queryFn: ({ signal }) => getAdminEpisode(apiClient, episodeId, signal),
    enabled: valid
  });
  const status = episode.error instanceof ApiRequestError ? episode.error.status : undefined;
  if (!valid || status === 404 || (episode.data && episode.data.titleId !== movieId)) {
    return <NotFoundPage link={{ to: returnTo, label: copy.episodes }} />;
  }
  if (status === 403) return <ForbiddenPage />;
  if (episode.isError) {
    return <ErrorState title={copy.loadError} error={episode.error} onRetry={() => void episode.refetch()} />;
  }
  if (!episode.data) return <LoadingState label={copy.loading} />;
  const data = episode.data;
  const videoStatus = data.videoStatus === null ? null
    : VIDEO_ASSET_STATUSES.find(candidate => candidate === data.videoStatus) ?? UNKNOWN_ENUM_VALUE;
  return <MovieUploadForm episodeId={episodeId} movieId={movieId} title={data.name ?? data.displayLabel
    ?? String(data.ordinal)} videoStatus={videoStatus} returnTo={returnTo} />;
}

function MovieUploadRequest({ movieId }: { movieId: string }) {
  const movie = useAdminMovieDetail(movieId);
  const returnTo = getAdminMoviesReturnTo(useLocation().state);
  if (!isCanonicalUuid(movieId) || (movie.isError && movie.error instanceof ApiRequestError && [400, 404].includes(movie.error.status))) {
    return <NotFoundPage title={vi.catalog.titleMissing} description={vi.catalog.titleMissingDescription} link={{ to: returnTo, label: vi.catalog.backToTitles }} />;
  }
  if (movie.isError && movie.error instanceof ApiRequestError && movie.error.status === 403) return <ForbiddenPage />;
  if (!movie.data && movie.isError) return <ErrorState title={vi.catalog.titleLoadFailed} error={movie.error} headingLevel={1} onRetry={() => void movie.refetch()} isRetrying={movie.isFetching} />;
  if (!movie.data) return <><h1>{vi.upload.heading}</h1><LoadingState label={vi.catalog.loadingTitle} /></>;
  return <MovieUploadForm movieId={movieId} title={movie.data.title} videoStatus={movie.data.videoStatus}
    returnTo={returnTo} />;
}

interface MovieUploadFormProps {
  movieId: string;
  episodeId?: string;
  title: string;
  /** The film episode's exact status; viewer pages show only availability, and only for published titles. */
  videoStatus: MovieDetail['videoStatus'];
  returnTo: string;
}

function MovieUploadForm({ movieId, episodeId, title, videoStatus, returnTo }: MovieUploadFormProps) {
  const { phase, file, validation, percent, outcome, pending, canUpload, selectFile, submit, cancel,
    statusRef, outcomeRef, fileInputRef } = useVideoUpload(movieId, episodeId);
  const guard = <UploadExitGuard pending={pending} sending={phase === 'sending'} cancel={cancel}
    outcomeRef={outcomeRef} statusRef={statusRef} />;
  if (outcome?.kind === 'forbidden' || outcome?.kind === 'notFound') return <>{guard}
    <div ref={outcomeRef} tabIndex={-1}>
      {outcome.kind === 'forbidden' ? <ForbiddenPage />
        : <NotFoundPage title={vi.catalog.titleMissing} description={vi.catalog.titleMissingDescription} link={{ to: returnTo, label: vi.catalog.backToTitles }} />}
    </div>
  </>;
  const guidance = outcome && ['accepted', 'unknown', 'cancelled'].includes(outcome.kind);
  return <section className="max-w-2xl">
    {guard}
    <h1 className="text-3xl font-semibold">{episodeId ? copy.upload : vi.upload.heading}</h1>
    <p className="mt-2">{vi.upload.titleLabel} {title}</p>
    <p className="mt-2">{vi.upload.videoStatusLabel} {videoStatus === null ? vi.common.none : vi.videoStatuses[videoStatus]}</p>
    <Link className={`${secondaryButtonClass} mt-4`} to={returnTo}>{vi.catalog.backToTitles}</Link>
    <form className="mt-6 grid gap-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="font-medium" htmlFor="movie-video-file">{vi.upload.file}</label>
      <input accept={VIDEO_FILE_ACCEPT} aria-describedby={validation ? 'movie-video-help movie-video-error' : 'movie-video-help'}
        aria-invalid={Boolean(validation)} disabled={pending} id="movie-video-file" onChange={(event) => selectFile(event.target.files?.[0] ?? null)}
        ref={fileInputRef} type="file" />
      <p id="movie-video-help">{vi.upload.fileHelp(MAX_UPLOAD_SIZE_MB)}</p>
      {validation ? <p id="movie-video-error" role="alert">{validation}</p> : null}
      {!file ? <p>{vi.upload.noFile}</p> : null}
      <div className="flex gap-3">
        <button className={primaryButtonClass} disabled={!canUpload} type="submit">{vi.upload.button}</button>
        {phase === 'sending' ? <button id="cancel-video-upload" className={secondaryButtonClass} onClick={cancel} type="button">{vi.upload.cancelUpload}</button> : null}
      </div>
      <div aria-label={vi.upload.status} aria-live="polite" ref={statusRef} role="status" tabIndex={-1}>
        {phase === 'checking' ? vi.upload.checking : phase === 'saving' ? vi.upload.saving
          : phase === 'sending' ? <>
            <label className="sr-only" htmlFor="video-upload-progress">{vi.upload.progress}</label>
            <ProgressBar id="video-upload-progress" max={100} value={percent ?? undefined} />
            <span>{percent === null ? vi.upload.sending : vi.upload.sent(percent)}</span>
          </> : null}
      </div>
    </form>
    {outcome ? <div aria-labelledby="upload-outcome-heading" className="mt-6 rounded border border-slate-600 p-4"
      ref={outcomeRef} role="region" tabIndex={-1}>
      <h2 className="text-xl font-semibold" id="upload-outcome-heading">{outcome.message}</h2>
      {outcome.requestId ? <p className="mt-2">{vi.common.requestId} <span className="font-mono">{outcome.requestId}</span></p> : null}
      {guidance ? <div className="mt-3">
        <p>{vi.upload.noExistingChanges}</p>
        <p>{vi.upload.noAutoRetry}</p>
        <p>{vi.upload.busyNotice}</p>
        <p>{vi.upload.newAssetNotice}</p>
        {outcome.kind === 'cancelled' ? <p>{vi.upload.cancelCaveat}</p> : null}
      </div> : null}
    </div> : null}
  </section>;
}
