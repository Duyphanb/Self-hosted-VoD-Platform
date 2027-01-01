import { RevisionReview, type Review } from '../../admin/RevisionReview';
import { conflict, revision, uncertain } from '../../admin/revisions';
import { revisionText as r } from '../../../strings/revision';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ErrorState } from '../../../components/StateViews';
import { Dialog } from '../../../components/Dialog';
import { Button } from '../../../components/Button';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { useApiClient } from '../../auth/AuthContext';
import { archiveMovie, getAdminMovie } from '../adminMoviesApi';
import { movieKeys, type MovieSummary } from '../moviesApi';

interface ArchiveMovieDialogProps {
  movie: Pick<MovieSummary, 'id' | 'title' | 'slug' | 'releaseYear' | 'version'>;
  returnFocusTo: HTMLElement;
  onClose(): void;
  onArchived(message: string): void;
  onForbidden(): void;
}

/** Archive is a confirmed soft delete; a failed request leaves the dialog open for another try. */
export function ArchiveMovieDialog({
  movie, returnFocusTo, onClose, onArchived, onForbidden
}: ArchiveMovieDialogProps) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const completed = useRef(false);
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState<unknown>(null);

  const restoreFocus = () => {
    if (!completed.current && returnFocusTo.isConnected) returnFocusTo.focus();
    else document.getElementById('admin-movies-heading')?.focus();
  };

  const confirm = async () => {
    if (inFlight.current || review) return;
    inFlight.current = true;
    // Both buttons become disabled while saving; keep focus inside the still-focusable dialog.
    dialogRef.current?.focus();
    setPending(true);
    setError(null);
    try {
      await archiveMovie(apiClient, movie.id, revision(movie.version));
      queryClient.removeQueries({ queryKey: movieKeys.detail(movie.id), exact: true });
      completed.current = true;
      onArchived(strings.catalog.archived);
      void queryClient.invalidateQueries({ queryKey: movieKeys.all });
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.status === 404) {
        queryClient.removeQueries({ queryKey: movieKeys.detail(movie.id), exact: true });
        completed.current = true;
        onArchived(strings.catalog.titleGone);
        void queryClient.invalidateQueries({ queryKey: movieKeys.all });
      } else if (failure instanceof ApiRequestError && failure.status === 403) {
        onForbidden();
      } else if (conflict(failure) || uncertain(failure)) {
        setReview(conflict(failure) ? 'conflict' : 'unknown');
        void queryClient.invalidateQueries({ queryKey: movieKeys.all });
      } else if (!(failure instanceof AuthenticationSupersededError)) {
        setError(failure);
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog
      labelledBy="archive-movie-title"
      describedBy="archive-movie-description"
      dialogRef={dialogRef}
      initialFocusRef={cancelRef}
      onEscape={() => { if (!inFlight.current) onClose(); }}
      returnFocus={restoreFocus}
    >
      <div className="grid min-w-0 gap-4 [overflow-wrap:anywhere]">
        <h2 className="break-words text-xl font-semibold text-text" id="archive-movie-title">
          {strings.catalog.archiveTitle(movie.title)}
        </h2>
        <p className="text-sm text-text-muted" id="archive-movie-description">
          <span className="mb-2 block font-medium text-text">
            {movie.slug}{movie.releaseYear !== null && ' · ' + strings.common.formatYear(movie.releaseYear)}
          </span>
          {strings.catalog.archiveHelp}
        </p>
        {review && <RevisionReview mode={review} read={() => getAdminMovie(apiClient, movie.id)}>
          {latest => <>
            <p>{r.base} · {movie.title} · {movie.version}</p>
            <p>{r.mine} · {strings.catalog.archivedCurrent}</p>
            <p>{r.latest} · {latest.title} · {latest.status} · {latest.version}</p>
            <p>{r.archiveHelp}</p>
          </>}
        </RevisionReview>}
        {error !== null ? <ErrorState error={error} title={strings.catalog.archiveFailed} /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" disabled={pending} onClick={onClose} ref={cancelRef} type="button">{strings.common.cancel}</Button>
          <Button
            variant="danger"
            disabled={pending || !!review}
            onClick={() => void confirm()}
            type="button"
          >
            {pending ? strings.catalog.archivingShort : strings.catalog.archive}
          </Button>
        </div>
        <span className="sr-only" role="status">{pending ? strings.catalog.archiving : ''}</span>
      </div>
    </Dialog>
  );
}
