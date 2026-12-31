import { workspace as t } from '../../../strings/adminWorkspace';
import { queue } from '../../../strings/encoding';
import { studio } from '../../../strings/encodingStudio';
import { useCoordinator } from '../batchUpload';
import { queueLink } from '../encodingQueue';
import { AdminTitleHeader } from '../components/AdminTitleHeader';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useState } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Field, ProgressBar, TextInput } from '../../../components/Primitives';
import { useLocation, useParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { Button, LinkButton } from '../../../components/Button';
import { ApiRequestError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { adminTitleNavigation, getAdminMoviesReturnTo } from '../adminMovieNavigation';
import { UploadExitGuard } from '../components/UploadExitGuard';
import { useAdminMovieDetail } from '../adminMovieQueries';
import { useApiClient } from '../../auth/AuthContext';
import { episodeKey, getAdminEpisode, type AdminEpisode } from '../catalogAdminApi';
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

// Route keys reset this flag. After first display a background refresh must not discard the
// selected file or the focused 202 receipt. ID mismatches and access denials still take precedence.
function useUploadDataReady(query: UseQueryResult) {
  const [ready, setReady] = useState(false);
  if (!ready && query.isSuccess && query.fetchStatus === 'idle') setReady(true);
  return ready;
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
  const ready = useUploadDataReady(episode);
  const status = episode.error instanceof ApiRequestError ? episode.error.status : undefined;
  if (!isCanonicalUuid(movieId)) {
    return <NotFoundPage link={{ to: '/admin/titles', label: strings.catalog.backToTitles }} />;
  }
  if (!valid || status === 404 || status === 400
    || (episode.data && (episode.data.titleId !== movieId || episode.data.id !== episodeId))) {
    return <NotFoundPage link={{ to: returnTo, label: strings.admin.backToEpisodes }} />;
  }
  if (status === 403) return <ForbiddenPage />;
  if (episode.isError && (!ready || !episode.data)) {
    return <ErrorState title={strings.admin.loadError} error={episode.error} onRetry={() => void episode.refetch()} />;
  }
  if (!episode.data || !ready) {
    return <LoadingState label={strings.admin.loading} />;
  }
  return <MovieUploadRequest movieId={movieId} episode={episode.data} />;
}

function MovieUploadRequest({ movieId, episode }: { movieId: string; episode?: AdminEpisode }) {
  // Reuse the parent just loaded by the episode list. Submit still checks the selected episode afresh.
  const movie = useAdminMovieDetail(movieId, episode ? { staleTime: 30_000 } : undefined);
  const ready = useUploadDataReady(movie);
  const returnTo = getAdminMoviesReturnTo(useLocation().state);
  if (!isCanonicalUuid(movieId) || (movie.data && movie.data.id !== movieId)
    || (movie.isError && movie.error instanceof ApiRequestError && [400, 404].includes(movie.error.status))) {
    return <NotFoundPage title={strings.catalog.titleMissing} description={strings.catalog.titleMissingDescription}
      link={{ to: returnTo, label: strings.catalog.backToTitles }} />;
  }
  if (movie.isError && movie.error instanceof ApiRequestError && movie.error.status === 403) return <ForbiddenPage />;
  if (movie.isError && (!movie.data || (episode && !ready))) {
    return <ErrorState title={strings.catalog.titleLoadFailed} error={movie.error}
      headingLevel={1} onRetry={() => void movie.refetch()} isRetrying={movie.isFetching} />;
  }
  if (!movie.data || (episode && !ready)) return <>
    <h1 className="text-page font-semibold">{episode ? strings.admin.upload : strings.upload.heading}</h1>
    <LoadingState label={strings.catalog.loadingTitle} />
  </>;
  const videoStatus = !episode ? movie.data.videoStatus : episode.videoStatus === null ? null
    : VIDEO_ASSET_STATUSES.find(candidate => candidate === episode.videoStatus) ?? UNKNOWN_ENUM_VALUE;
  return <MovieUploadForm movieId={movieId} movie={movie.data} videoStatus={videoStatus}
    episode={episode} returnTo={episode ? `/admin/titles/${movieId}/episodes` : returnTo} />;
}

interface MovieUploadFormProps {
  movieId: string;
  episode?: AdminEpisode;
  movie: MovieDetail;
  /** The film episode's exact status; viewer pages show only availability, and only for published titles. */
  videoStatus: MovieDetail['videoStatus'];
  returnTo: string;
}

function MovieUploadForm({ movieId, episode, movie, videoStatus, returnTo }: MovieUploadFormProps) {
  const { origin } = adminTitleNavigation(useLocation().state, movie.franchise?.id);
  const backLabel = episode ? strings.admin.backToEpisodes : strings.catalog.backToTitles;
  const batch = useCoordinator()?.batch;
  const busy = batch?.state === 'running' || batch?.state === 'stopping';
  const film = movie.contentType === 'MOVIE';
  const draft = (film ? movie.status : episode?.status) === 'DRAFT';
  const target = episode ?? movie.episode;
  const [checked, setChecked] = useState(false);
  const { phase, file, validation, percent, outcome, pending, canUpload, selectFile, submit, cancel,
    statusRef, outcomeRef, fileInputRef } = useVideoUpload(movieId, episode?.id, target?.id, film);
  const unresolved = outcome?.kind === 'unknown' && !checked;
  const guard = <UploadExitGuard pending={pending} sending={phase === 'sending'} cancel={cancel}
    outcomeRef={outcomeRef} statusRef={statusRef} />;
  if (outcome?.kind === 'forbidden' || outcome?.kind === 'notFound') return <>{guard}
    <div ref={outcomeRef} tabIndex={-1}>
      {outcome.kind === 'forbidden' ? <ForbiddenPage />
        : <NotFoundPage title={strings.catalog.titleMissing} description={strings.catalog.titleMissingDescription}
          link={{ to: returnTo, label: backLabel }} />}
    </div>
  </>;
  const guidance = outcome && ['accepted', 'unknown', 'cancelled'].includes(outcome.kind);
  return <section className="min-w-0">
    {guard}
    <AdminTitleHeader movie={movie} section="video" />
    <div className="admin-block mt-5 max-w-3xl">
    <h2 className="text-xl font-semibold">{episode ? strings.admin.upload : strings.upload.heading}</h2>
    {episode && <div className="mt-2 grid gap-1">
      <strong>{strings.admin.uploadEpisode(episode)}</strong>
      <p className="text-sm text-text-muted">{t.uploadHint}</p>
    </div>}
    <p className="mt-2">
      {strings.upload.videoStatusLabel}{' '}
      {videoStatus === null ? strings.common.none : strings.videoStatuses[videoStatus]}
    </p>
    <LinkButton className="mt-4" variant="secondary" state={origin} to={returnTo}>{backLabel}</LinkButton>
    {!draft && <div className="mt-3 grid gap-2">
      <p className="text-amber-200">{film ? studio.movieWithdraw : studio.episodeWithdraw}</p>
      <LinkButton variant="secondary" state={origin}
        to={'/admin/titles/' + movieId + (film ? '/edit' : '/episodes')}>{film ? t.info : t.episodes}</LinkButton>
    </div>}
    {busy && <p role="status">{studio.busy}</p>}
    {videoStatus === 'READY' && <p>{studio.ready}</p>}
    {target && <p className="mt-3 text-sm text-text-muted [overflow-wrap:anywhere]">
      {queue.title} · {movie.id} · {queue.episode} · {target.id}
    </p>}
    <form className="mt-6 grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      if (!draft || busy || unresolved) return;
      setChecked(false);
      void submit();
    }}>
      <Field id="movie-video-file" label={strings.upload.file} help={strings.upload.fileHelp(MAX_UPLOAD_SIZE_MB)}
        error={validation ?? undefined}>
        {attributes => <TextInput {...attributes} accept={VIDEO_FILE_ACCEPT}
          disabled={pending || !draft || busy || unresolved}
          className="file:mr-3 file:min-h-6 file:rounded-control file:border-0 file:bg-raised file:px-2 file:text-text"
          onChange={event => selectFile(event.target.files?.[0] ?? null)} ref={fileInputRef} type="file" />}
      </Field>
      {!file ? <p className="text-metadata text-text-muted">{strings.upload.noFile}</p> : null}
      {file && target && <p className="[overflow-wrap:anywhere]">
        {studio.match(file.name, [movie.title, movie.partLabel, target.displayLabel, target.name]
          .filter(Boolean).join(' · '))}
      </p>}
      <p className="text-sm text-text-muted">{studio.limits}</p>
      <div className="flex flex-wrap gap-3">
        <Button disabled={!canUpload || busy || !draft || unresolved} type="submit">{strings.upload.button}</Button>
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
      {target && <LinkButton to={queueLink(movie.id, target.id)} state={origin} variant="secondary"
        target="_blank" rel="noopener">{queue.reconcile}</LinkButton>}
      {outcome.kind === 'accepted' && <p>{studio.receipt}</p>}
      {outcome.kind === 'unknown' && <div>
        <p>{studio.unknown}</p>
        <label><input type="checkbox" checked={checked}
          onChange={event => setChecked(event.target.checked)} /> {studio.replace}</label>
      </div>}
      {guidance ? <div className="mt-3">
        <p>{strings.upload.noExistingChanges}</p>
        <p>{strings.upload.noAutoRetry}</p>
        <p>{strings.upload.busyNotice}</p>
        <p>{strings.upload.newAssetNotice}</p>
        {outcome.kind === 'cancelled' ? <p>{strings.upload.cancelCaveat}</p> : null}
      </div> : null}
    </div> : null}
    </div>
  </section>;
}
