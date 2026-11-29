import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ErrorState } from '../../../components/StateViews';
import { Dialog } from '../../../components/Dialog';
import { Button } from '../../../components/Button';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { useApiClient } from '../../auth/AuthContext';
import { archiveMovie } from '../adminMoviesApi';
import { movieKeys, type MovieSummary } from '../moviesApi';

interface ArchiveMovieDialogProps {
  movie: Pick<MovieSummary, 'id' | 'title'>;
  returnFocusTo: HTMLElement;
  onClose(): void;
  onArchived(message: string): void;
  onForbidden(): void;
}

/** Archive is a confirmed soft delete; a failed request leaves the dialog open for another try. */
export function ArchiveMovieDialog({ movie, returnFocusTo, onClose, onArchived, onForbidden }: ArchiveMovieDialogProps) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const completed = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const restoreFocus = () => {
    if (!completed.current && returnFocusTo.isConnected) returnFocusTo.focus();
    else document.getElementById('admin-movies-heading')?.focus();
  };

  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    // Both buttons become disabled while saving; keep focus inside the still-focusable dialog.
    dialogRef.current?.focus();
    setPending(true);
    setError(null);
    try {
      await archiveMovie(apiClient, movie.id);
      queryClient.removeQueries({ queryKey: movieKeys.detail(movie.id), exact: true });
      completed.current = true;
      onArchived('Archived');
      void queryClient.invalidateQueries({ queryKey: movieKeys.all });
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.status === 404) {
        queryClient.removeQueries({ queryKey: movieKeys.detail(movie.id), exact: true });
        completed.current = true;
        onArchived('Movie no longer exists');
        void queryClient.invalidateQueries({ queryKey: movieKeys.all });
      } else if (failure instanceof ApiRequestError && failure.status === 403) {
        onForbidden();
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
      <div className="grid gap-4">
        <h2 className="break-words text-xl font-semibold text-text" id="archive-movie-title">
          Archive '{movie.title}'?
        </h2>
        <p className="text-sm text-text-muted" id="archive-movie-description">
          Hidden from users. Video and user data are kept. Restore by setting Draft or Published.
        </p>
        {error !== null ? <ErrorState error={error} title="Movie could not be archived" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" disabled={pending} onClick={onClose} ref={cancelRef} type="button">Cancel</Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => void confirm()}
            type="button"
          >
            {pending ? 'Archiving…' : 'Archive'}
          </Button>
        </div>
        <span className="sr-only" role="status">{pending ? 'Archiving movie…' : ''}</span>
      </div>
    </Dialog>
  );
}
