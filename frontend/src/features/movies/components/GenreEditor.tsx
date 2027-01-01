import { vietnameseStrings as strings } from '../../../strings/vi';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { TextInput } from '../../../components/Primitives';
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { errorDetails, errorSummary } from '../../../lib/api/errorDetails';
import { revisionText as r } from '../../../strings/revision';
import { useApiClient } from '../../auth/AuthContext';
import { createGenre, type Genre } from '../adminMoviesApi';
import { uncertain } from '../../admin/revisions';
import { useAdminGenres } from '../adminMovieQueries';
import { normalizeCatalogName, validateGenreName, type MovieFormErrors } from '../movieFormModel';

interface GenreEditorProps {
  value: Genre[];
  initialDraft?: string;
  initialUnknown?: boolean;
  onPending?: (value: boolean) => void;
  beforeCreate?: () => Promise<boolean>;
  onChange: (genres: Genre[]) => void;
  errors?: MovieFormErrors;
  disabled?: boolean;
  onForbidden?: () => void;
  onDraftChange?: (draft: string, unknown: boolean) => void;
}

export function GenreEditor({
  value, onChange, errors = {}, disabled = false, onForbidden, onDraftChange, initialDraft = '', initialUnknown = false,
  onPending, beforeCreate
}: GenreEditorProps) {
  const api = useApiClient();
  const [draft, setDraft] = useState(initialDraft);
  const [unknown, setUnknown] = useState(initialUnknown);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const removalFocus = useRef<number | null>(null);
  const genres = useAdminGenres();
  const forbidden = genres.error instanceof ApiRequestError && genres.error.status === 403;
  const failed = genres.isError && !(genres.error instanceof AuthenticationSupersededError);
  const selected = value.map(item => genres.data?.find(genre => genre.id === item.id) ?? item);
  const indexedErrors = selected.map((item, index) => errors[`genres[${index}]`]
    ?? (genres.data && !genres.data.some(genre => genre.id === item.id) ? r.missingGenre : null));
  const error = localError ?? errors.genres;
  const errorIds = [error ? 'movie-genres-error' : '', ...indexedErrors.map((message, index) => message ? `movie-genres-${index}-error` : '')]
    .filter(Boolean).join(' ') || undefined;

  useEffect(() => {
    if (forbidden) onForbidden?.();
  }, [forbidden, onForbidden]);

  useLayoutEffect(() => {
    if (removalFocus.current === null) return;
    const index = removalFocus.current;
    removalFocus.current = null;
    const nextChip = document.getElementById(`movie-genre-${index}-remove`);
    if (nextChip) nextChip.focus();
    else inputRef.current?.focus();
  }, [value]);

  const changeDraft = (next: string) => {
    setDraft(next);
    setLocalError(null);
    onDraftChange?.(next, false);
  };

  const addGenre = async (create = false) => {
    if (disabled || unknown || sending.current) return;
    const invalid = validateGenreName(draft);
    const normalized = normalizeCatalogName(draft);
    const choice = genres.data?.find(genre => genre.name === normalized);
    const message = invalid ?? (value.length >= 10 ? strings.catalog.maximumGenres : null)
      ?? (value.some(genre => genre.id === choice?.id) || (create && choice) ? strings.catalog.existingGenre : null);
    if (message) {
      setLocalError(message);
      return;
    }
    if (!create) {
      if (!choice) return setLocalError(r.selectGenre);
      onChange([...value, choice]);
      changeDraft('');
      return;
    }
    sending.current = true;
    setBusy(true);
    onPending?.(true);
    try {
      if (beforeCreate && !await beforeCreate()) return;
      const created = await createGenre(api, normalized);
      onChange([...value, created]);
      changeDraft('');
      await genres.refetch();
    } catch (failure) {
      if (failure instanceof ApiRequestError && failure.status === 403) onForbidden?.();
      else if (uncertain(failure)) {
        setUnknown(true);
        setChecked(false);
        onDraftChange?.(draft, true);
        setLocalError(r.unknown + ' · ' + r.unknownHelp);
      } else if (failure instanceof ApiRequestError && failure.apiError?.code === 'GENRE_CONFLICT') {
        setLocalError(r.duplicateGenre);
        await genres.refetch();
      } else setLocalError(errorSummary(errorDetails(failure)));
    } finally {
      sending.current = false;
      setBusy(false);
      onPending?.(false);
    }
  };

  return (
    <div className="grid gap-3">
      <label className="text-sm font-medium text-text" htmlFor="movie-genres">{strings.catalog.addGenre}</label>
      <ul aria-label={strings.catalog.selectedGenres} className="flex flex-wrap gap-2">
        {selected.map((genre, index) => (
          <li className="rounded-control border border-line bg-raised px-3 py-1 text-sm" key={genre.id}>
            <span>{genre.name}</span>{' '}
            <Button
              aria-label={strings.catalog.removeGenre(genre.name)}
              className="ml-2" size="icon" variant="ghost"
              disabled={disabled || busy || unknown}
              id={`movie-genre-${index}-remove`}
              onClick={() => {
                removalFocus.current = Math.min(index, value.length - 2);
                onChange(value.filter((_, position) => position !== index));
                setLocalError(null);
              }}
              type="button"
            >×</Button>
            {indexedErrors[index] ? <p className="mt-1 text-danger" id={`movie-genres-${index}-error`}>
              {indexedErrors[index]}
            </p> : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <TextInput
          aria-describedby={errorIds ? `movie-genres-hint ${errorIds}` : 'movie-genres-hint'}
          aria-invalid={Boolean(errorIds)}
          className="min-w-0 flex-1"
          disabled={disabled || busy || unknown}
          id="movie-genres"
          list="movie-genre-suggestions"
          ref={inputRef}
          onChange={(event) => changeDraft(event.target.value)}
          onKeyDown={(event) => {
            if (disabled || event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' || event.key === ',') {
              event.preventDefault();
              void addGenre();
            } else if (event.key === 'Backspace' && draft === '' && value.length) {
              event.preventDefault();
              onChange(value.slice(0, -1));
              setLocalError(null);
            }
          }}
          value={draft}
        />
        <datalist id="movie-genre-suggestions">
          {(genres.data ?? []).filter((genre) => !value.some(item => item.id === genre.id))
            .map((genre) => <option key={genre.id} value={genre.name} />)}
        </datalist>
        <Button variant="secondary" disabled={disabled || busy || unknown} onClick={() => void addGenre()}>
          {strings.catalog.addGenre}
        </Button>
        <Button variant="secondary" disabled={disabled || busy || unknown || !draft.trim()}
          onClick={() => void addGenre(true)}>{r.create}</Button>
      </div>
      <p className="text-sm text-text-muted" id="movie-genres-hint">{strings.catalog.genreHelp}</p>
      <p className="text-sm text-text-muted">{r.createHelp}</p>
      {unknown && <div className="grid gap-2">
        <p>{r.unknown}</p>
        <Button disabled={genres.isFetching} onClick={async () => {
          setChecked((await genres.refetch()).isSuccess);
        }}>{r.checkGenre}</Button>
        {checked && <>
          <ul>{genres.data?.map(row => <li key={row.id}>{row.name} · {row.slug} · {row.id}</li>)}</ul>
          <Button onClick={() => {
            setUnknown(false);
            changeDraft('');
          }}>{r.reselect}</Button>
        </>}
      </div>}
      {error ? <p className="text-sm text-danger" id="movie-genres-error" role="alert">{error}</p> : null}
      {failed && !forbidden ? (
        <div className="text-sm text-danger">
          <p>{strings.catalog.genreSuggestionsFailed} {errorSummary(errorDetails(genres.error))}</p>
          <Button variant="secondary" disabled={genres.isFetching || disabled}
            onClick={() => void genres.refetch()}>
            {strings.catalog.retryGenreSuggestions}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
