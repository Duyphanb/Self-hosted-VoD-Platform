import { vietnameseStrings as strings } from '../../../strings/vi';
import { useQuery } from '@tanstack/react-query';
import { Field, ProgressBar, TextInput } from '../../../components/Primitives';
import { useLocation, useParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { Button, LinkButton } from '../../../components/Button';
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
    return <NotFoundPage link={{ to: returnTo, label: strings.admin.episodes }} />;
  }
  if (status === 403) return <ForbiddenPage />;
  if (episode.isError) {
    return <ErrorState title={strings.admin.loadError} error={episode.error} onRetry={() => void episode.refetch()} />;
  }
  if (!episode.data) return <LoadingState label={strings.admin.loading} />;
  const data = episode.data;
  const videoStatus = data.videoStatus === null ? null
    : VIDEO_ASSET_STATUSES.find(candidate => candidate === data.videoStatus) ?? UNKNOWN_ENUM_VALUE;
  return <MovieUploadForm episodeId={episodeId} movieId={movieId} title={data.name ?? data.displayLabel
    ?? String(data.ordinal)} videoStatus={videoStatus} returnTo={returnTo} />;
}

function MovieUploadRequest({ movieId }: { movieId: string }) {
  const movie = useAdminMovieDetail(movieId);
  const returnTo = getAdminMoviesReturnTo(useLocation().state);
  if (!isCanonicalUuid(movieId)
    || (movie.isError && movie.error instanceof ApiRequestError && [400, 404].includes(movie.error.status))) {
    return <NotFoundPage title={strings.catalog.titleMissing} description={strings.catalog.titleMissingDescription}
      link={{ to: returnTo, label: strings.catalog.backToTitles }} />;
  }
  if (movie.isError && movie.error instanceof ApiRequestError && movie.error.status === 403) return <ForbiddenPage />;
  if (!movie.data && movie.isError) return <ErrorState title={strings.catalog.titleLoadFailed} error={movie.error}
    headingLevel={1} onRetry={() => void movie.refetch()} isRetrying={movie.isFetching} />;
  if (!movie.data) return <>
    <h1 className="text-page font-semibold">{strings.upload.heading}</h1>
    <LoadingState label={strings.catalog.loadingTitle} />
  </>;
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
        : <NotFoundPage title={strings.catalog.titleMissing} description={strings.catalog.titleMissingDescription}
          link={{ to: returnTo, label: strings.catalog.backToTitles }} />}
    </div>
  </>;
  const guidance = outcome && ['accepted', 'unknown', 'cancelled'].includes(outcome.kind);
  return <section className="max-w-2xl">
    {guard}
    <h1 className="text-page font-semibold">{episodeId ? strings.admin.upload : strings.upload.heading}</h1>
    <p className="mt-2">{strings.upload.titleLabel} {title}</p>
    <p className="mt-2">
      {strings.upload.videoStatusLabel}{' '}
      {videoStatus === null ? strings.common.none : strings.videoStatuses[videoStatus]}
    </p>
    <LinkButton className="mt-4" variant="secondary" to={returnTo}>{strings.catalog.backToTitles}</LinkButton>
    <form className="mt-6 grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <Field id="movie-video-file" label={strings.upload.file} help={strings.upload.fileHelp(MAX_UPLOAD_SIZE_MB)}
        error={validation ?? undefined}>
        {attributes => <TextInput {...attributes} accept={VIDEO_FILE_ACCEPT} disabled={pending}
          className="file:mr-3 file:min-h-6 file:rounded-control file:border-0 file:bg-raised file:px-2 file:text-text"
          onChange={event => selectFile(event.target.files?.[0] ?? null)} ref={fileInputRef} type="file" />}
      </Field>
      {!file ? <p className="text-metadata text-text-muted">{strings.upload.noFile}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button disabled={!canUpload} type="submit">{strings.upload.button}</Button>
        {phase === 'sending' ? <Button id="cancel-video-upload" variant="secondary" onClick={cancel}>
          {strings.upload.cancelUpload}
        </Button> : null}
      </div>
      <div aria-label={strings.upload.status} aria-live="polite" ref={statusRef} role="status" tabIndex={-1}>
        {phase === 'checking' ? strings.upload.checking : phase === 'saving' ? strings.upload.saving
          : phase === 'sending' ? <>
            <label className="sr-only" htmlFor="video-upload-progress">{strings.upload.progress}</label>
            <ProgressBar id="video-upload-progress" max={100} value={percent ?? undefined} />
            <span>{percent === null ? strings.upload.sending : strings.upload.sent(percent)}</span>
          </> : null}
      </div>
    </form>
    {outcome ? <div aria-labelledby="upload-outcome-heading"
      className="mt-6 rounded-panel border border-line bg-surface p-4" ref={outcomeRef} role="region" tabIndex={-1}>
      <h2 className="text-xl font-semibold" id="upload-outcome-heading">{outcome.message}</h2>
      {outcome.requestId ? <p className="mt-2">
        {strings.common.requestId} <span className="font-mono">{outcome.requestId}</span>
      </p> : null}
      {guidance ? <div className="mt-3">
        <p>{strings.upload.noExistingChanges}</p>
        <p>{strings.upload.noAutoRetry}</p>
        <p>{strings.upload.busyNotice}</p>
        <p>{strings.upload.newAssetNotice}</p>
        {outcome.kind === 'cancelled' ? <p>{strings.upload.cancelCaveat}</p> : null}
      </div> : null}
    </div> : null}
  </section>;
}
