import { useDraftSync } from '../../admin/DraftSync';
import { revisionText as r } from '../../../strings/revision';
import { Compare, RevisionReview, type Review } from '../../admin/RevisionReview';
import { conflict, uncertain } from '../../admin/revisions';
import { useSessionDraft } from '../../admin/drafts';
import { workspace as t } from '../../../strings/adminWorkspace';
import { studio } from '../../../strings/encodingStudio';
import { AdminTitleHeader } from '../components/AdminTitleHeader';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { Field, Select, TextArea, TextInput } from '../../../components/Primitives';
import { useEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { type ApiClient, ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { slugify } from '../../../lib/slug';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { useApiClient } from '../../auth/AuthContext';
import { createMovie, updateMovie, getAdminMovie, listAdminMovies, listAdminGenres, searchPeople,
  type AdminTitleDetail, type UpsertMovieRequest } from '../adminMoviesApi';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { TitleArtwork } from '../components/TitleArtwork';
import { CreditsEditor } from '../components/CreditsEditor';
import { GenreEditor } from '../components/GenreEditor';
import { UnsavedMovieChanges } from '../components/UnsavedMovieChanges';
import { createEmptyMovieForm, mapMovieFormError, movieDetailToForm, toMoviePayload, trimCatalogText, validateMovieForm,
  type MovieFormErrors, type MovieFormValues } from '../movieFormModel';
import { CONTENT_TYPES, MATURITY_RATINGS, movieKeys } from '../moviesApi';
import { franchiseKey, listFranchises, partRoles, getFranchise } from '../catalogAdminApi';
import { useAdminMovieDetail, useAdminGenres } from '../adminMovieQueries';


export function AdminMovieFormPage() {
  const movieId = useParams().movieId;
  return movieId === undefined
    ? <MovieForm initialValues={createEmptyMovieForm()} key="new" />
    : <EditMovieRequest key={movieId.toLowerCase()} movieId={movieId.toLowerCase()} />;
}

function EditMovieRequest({ movieId }: { movieId: string }) {
  const { data, error, isError, isFetching, isFetchedAfterMount, isSuccess, refetch } = useAdminMovieDetail(movieId, { refetchOnMount: 'always' });
  const { hash, key } = useLocation();
  const [initialMovie, setInitialMovie] = useState<AdminTitleDetail | null>(null);
  useEffect(() => {
    if (!initialMovie || !['#title-art', '#credits'].includes(hash)) return;
    const id = requestAnimationFrame(() => {
      const target = document.getElementById(hash.slice(1));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'start' });
    });
    return () => cancelAnimationFrame(id);
  }, [hash, key, initialMovie]);
  // Only a settled GET from this visit may initialize a full-replacement edit form.
  if (initialMovie === null && isFetchedAfterMount && isSuccess && !isFetching) setInitialMovie(data);
  const failed = isError && !(error instanceof AuthenticationSupersededError);
  if (!isCanonicalUuid(movieId) || (data && data.id !== movieId)
    || (failed && error instanceof ApiRequestError && [400, 404].includes(error.status))) {
    return <NotFoundPage title={strings.catalog.titleMissing} description={strings.catalog.titleMissingDescription}
      link={{ to: '/admin/titles', label: strings.catalog.backToTitles }} />;
  }
  if (isError && error instanceof ApiRequestError && error.status === 403) return <ForbiddenPage />;
  if (failed && initialMovie === null) return <ErrorState error={error} headingLevel={1} isRetrying={isFetching}
    onRetry={() => void refetch()} title={strings.catalog.titleLoadFailed} />;
  if (initialMovie === null) return <>
    <h1 className="text-page font-semibold">{strings.catalog.editTitle}</h1>
    <LoadingState label={strings.catalog.loadingTitle} />
  </>;
  // Initial state is captured once: background refetches must not overwrite an unsaved draft.
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      <AdminTitleHeader movie={data ?? initialMovie} section="edit" />
      {failed ? <ErrorState error={error} isRetrying={isFetching}
        onRetry={() => void refetch()} title={strings.catalog.titleRefreshFailed} /> : null}
      <MovieForm
        initialValues={movieDetailToForm(initialMovie)}
        movieId={movieId}
        initialFranchise={initialMovie.franchise?.name}
      />
      <div id="title-art" tabIndex={-1}><TitleArtwork movie={data ?? initialMovie} /></div>
    </div>
  );
}

type TitleDraft = FormState & {
  base: MovieFormValues;
  genreDraft: string;
  genreUnknown: boolean;
  review?: Review;
};
interface FormState { values: MovieFormValues; slugEdited: boolean }
function formReducer(state: FormState, patch: Partial<MovieFormValues>): FormState {
  const values = { ...state.values, ...patch };
  const slugEdited = state.slugEdited || patch.slug !== undefined;
  if (patch.title !== undefined && !slugEdited) values.slug = slugify(patch.title);
  return { values, slugEdited };
}

type Credits = MovieFormValues['people'];

// A person can be renamed without changing the title version. Search by the old name would
// miss them or match a namesake. Resolve all selected IDs in one pass over the directory.
async function refreshCredits(client: ApiClient, credits: Credits, latest: Credits, signal?: AbortSignal) {
  const names = new Map(latest.map(row => [row.personId, row.name]));
  const missing = new Set(credits.map(row => row.personId).filter(id => id && !names.has(id)));
  for (let page = 0; missing.size; page++) {
    const result = await searchPeople(client, '', page, signal, 100);
    for (const person of result.items) {
      if (missing.delete(person.id)) names.set(person.id, person.name);
    }
    if (page + 1 >= result.page.totalPages) break;
  }
  if (missing.size) throw new Error('Could not verify all selected credits');
  return credits.map(row => row.personId ? { ...row, name: names.get(row.personId)! } : row);
}

function MovieForm({ initialValues, movieId, initialFranchise }: {
  initialValues: MovieFormValues;
  movieId?: string;
  initialFranchise?: string;
}) {
  const session = useSessionDraft<TitleDraft>('title/' + (movieId ?? 'new'), () => ({
    values: initialValues, base: initialValues, slugEdited: !!movieId, genreDraft: '', genreUnknown: false
  }));
  const { draft: formState, setDraft, discard, keep } = session;
  const { values, base, genreDraft, review } = formState;
  const initialStatus = base.status;
  const [referencePending, setReferencePending] = useState(false);
  const [applied, setApplied] = useState(false);
  const catalog = useAdminGenres();
  const [clientErrors, setClientErrors] = useState<MovieFormErrors>({});
  const [serverErrors, setServerErrors] = useState<MovieFormErrors>({});
  const errors = { ...clientErrors, ...serverErrors };
  const touchedCredits = useRef(new Set<string>());
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  const [summaryRevision, focusSummary] = useReducer((revision: number) => revision + 1, 0);
  const [forbidden, setForbidden] = useState(false);
  const [missing, setMissing] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const allowNavigation = useRef(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const [loadFranchises, setLoadFranchises] = useState(
    !!values.franchiseId && values.franchiseId !== initialValues.franchiseId);
  const franchises = useQuery({
    queryKey: franchiseKey,
    queryFn: ({ signal }) => listFranchises(apiClient, signal),
    enabled: loadFranchises
  });
  const film = !values.contentType || values.contentType === 'MOVIE';
  const navigate = useNavigate();
  const { back: returnTo } = adminTitleNavigation(useLocation().state, initialValues.franchiseId);
  const dirty = formSnapshot(values) !== formSnapshot(base) || !!genreDraft || !!review;
  const [editorKey, setEditorKey] = useState(0);
  const [checkReferences, setCheckReferences] = useState<TitleDraft | undefined>(
    () => session.restored && !review ? formState : undefined);
  const [referenceFailure, setReferenceFailure] = useState<{ error: unknown }>();
  const sync = useDraftSync({
    slot: 'title/' + (movieId ?? 'new'), value: formState, dirty,
    restore: saved => {
      const people = saved.values.people;
      const values = new Set(people.map(row => row.key)).size === people.length ? saved.values : {
        ...saved.values, people: people.map((row, index) => ({ ...row, key: 'restored-' + index }))
      };
      const restored = { ...saved, values };
      setReferenceFailure(undefined);
      setCheckReferences(saved.review ? undefined : restored);
      setDraft(restored);
      setEditorKey(value => value + 1);
      setLoadFranchises(!!saved.values.franchiseId);
    },
    reset: () => {
      setCheckReferences(undefined);
      setReferenceFailure(undefined);
      discard();
      setDraft({ values: initialValues, base: initialValues, slugEdited: !!movieId, genreDraft: '', genreUnknown: false });
      setEditorKey(value => value + 1);
    }
  });
  useEffect(() => {
    if (!checkReferences || referenceFailure || sync.hidden) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { base, values } = checkReferences;
    // A transfer is local intent. Compare the source against its saved base, and the
    // destination against the order version pinned when the user selected it.
    const target = values.franchiseId;
    const transfer = target && target !== base.franchiseId;
    void Promise.all([
      movieId ? getAdminMovie(apiClient, movieId, signal) : undefined,
      refreshCredits(apiClient, values.people, [], signal),
      transfer ? getFranchise(apiClient, target, signal) : undefined,
      values.genres.length ? listAdminGenres(apiClient, signal) : []
    ]).then(([movie, people, destination, genres]) => {
      if (signal.aborted) return;
      const latest = movie ? movieDetailToForm(movie) : createEmptyMovieForm();
      const stale = formSnapshot(base) !== formSnapshot(latest)
        || (destination && destination.orderVersion !== values.franchiseOrderVersion)
        || values.genres.some(item => !genres.some(row => row.id === item.id && row.name === item.name));
      setDraft(current => ({
        ...current, values: { ...current.values, people }, review: stale ? 'conflict' : undefined
      }));
      setCheckReferences(undefined);
    }, error => {
      if (!signal.aborted) setReferenceFailure({ error });
    });
    return () => controller.abort();
  }, [apiClient, checkReferences, movieId, referenceFailure, setDraft, sync.hidden]);

  const destination = useQuery({
    queryKey: [...franchiseKey, values.franchiseId],
    queryFn: ({ signal }) => getFranchise(apiClient, values.franchiseId!, signal),
    enabled: !!values.franchiseId && !values.franchiseOrderVersion && !review && !checkReferences,
    refetchOnMount: 'always'
  });
  if (values.franchiseId && !values.franchiseOrderVersion && !review && !checkReferences && destination.isSuccess
    && !destination.isFetching && destination.data.franchise.id === values.franchiseId) {
    setDraft({ ...formState, values: { ...values, franchiseOrderVersion: destination.data.orderVersion } });
  }
  const mutation = useMutation({
    mutationFn: async (payload: UpsertMovieRequest) => {
      const saved = movieId ? await updateMovie(apiClient, movieId, payload) : await createMovie(apiClient, payload);
      if (!mounted.current) {
        void queryClient.invalidateQueries({ queryKey: movieKeys.all });
        return saved;
      }
      await queryClient.cancelQueries({ queryKey: movieKeys.adminDetail(saved.id), exact: true });
      if (!mounted.current) return saved;
      queryClient.setQueryData(movieKeys.adminDetail(saved.id), saved);
      void queryClient.invalidateQueries({ queryKey: movieKeys.all });
      void queryClient.invalidateQueries({ queryKey: franchiseKey });
      return saved;
    }
  });
  const pending = mutation.isPending || referencePending;
  const blocked = pending || !!review || sync.locked;
  const referenceBusy = (busy: boolean) => {
    setReferencePending(busy);
    if (!busy) sync.resume();
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (summaryRevision > 0) summaryRef.current?.focus();
  }, [summaryRevision]);

  const update = (patch: Partial<MovieFormValues>) => {
    const next = formReducer(formState, patch).values;
    for (const credit of next.people) {
      const old = values.people.find((row) => row.key === credit.key);
      if (old && (old.name !== credit.name || old.personId !== credit.personId || old.role !== credit.role)) {
        touchedCredits.current.add(credit.key);
      }
    }
    const keepUnchanged = (current: MovieFormErrors) => Object.fromEntries(Object.entries(current).filter(([key]) =>
      JSON.stringify(formFieldValue(values, key)) === JSON.stringify(formFieldValue(next, key))));
    setDraft(current => ({ ...current, ...formReducer(current, patch) }));
    setClientErrors(keepUnchanged);
    setServerErrors(keepUnchanged);
  };

  const validateField = (field: string) => {
    const validation = validateMovieForm(values);
    if (initialStatus !== 'PUBLISHED' && values.status === 'PUBLISHED') {
      validation.status = 'Hãy lưu bản nháp và xác nhận công khai tại Tập phim.';
    }
    if (movieId && base.contentType !== 'MOVIE' && values.contentType === 'MOVIE') {
      validation.contentType = 'Xác nhận chuyển thành phim lẻ tại Tập phim.';
    }
    setClientErrors((current) => ({
      ...Object.fromEntries(Object.entries(current).filter(([key]) => key !== field && !key.startsWith(`${field}[`))),
      ...Object.fromEntries(Object.entries(validation).filter(([key]) => {
        if (key !== field && !key.startsWith(`${field}[`)) return false;
        const row = /^people\[(\d+)\]/.exec(key);
        return hasSubmitted || !row || touchedCredits.current.has(values.people[Number(row[1])]?.key);
      }))
    }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlight.current || blocked) return;
    const next = !movieId && values.status === 'DRAFT'
      && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
    setHasSubmitted(true);
    const validation = validateMovieForm(values);
    if (initialStatus !== 'PUBLISHED' && values.status === 'PUBLISHED') {
      validation.status = 'Hãy lưu bản nháp và xác nhận công khai tại Tập phim.';
    }
    if (movieId && base.contentType !== 'MOVIE' && values.contentType === 'MOVIE') {
      validation.contentType = 'Xác nhận chuyển thành phim lẻ tại Tập phim.';
    }
    if (values.franchiseId && !values.franchiseOrderVersion) validation.franchiseOrder = strings.admin.loading;
    values.genres.forEach((genre, index) => {
      if (catalog.data && !catalog.data.some(item => item.id === genre.id)) validation[`genres[${index}]`] = r.missingGenre;
    });
    if (genreDraft) validation.genres = strings.catalog.unresolvedGenre;
    setClientErrors(validation);
    setServerErrors({});
    setGeneralErrors([]);
    if (Object.keys(validation).length) {
      focusSummary();
      return;
    }
    inFlight.current = true;
    try {
      if (!await sync.prepare()) return;
      const saved = await mutation.mutateAsync(toMoviePayload(values, base));
      if (!mounted.current) return;
      if (next && (saved.status !== 'DRAFT' || saved.contentType !== (values.contentType ?? 'MOVIE'))) {
        setDraft({ ...formState, review: 'unknown' });
        setGeneralErrors([studio.createUnknown]);
        focusSummary();
        return;
      }
      if (!await sync.remove(true) || !mounted.current) return;
      discard();
      allowNavigation.current = true;
      if (next) {
        navigate(`/admin/titles/${saved.id}/${film ? 'video' : 'episodes'}`, {
          replace: true, state: { returnTo }
        });
        return;
      }
      const message = !movieId ? strings.catalog.created
        : saved.version === base.version && saved.franchiseOrderVersion === base.franchiseOrderVersion
          ? r.unchanged : strings.catalog.updated;
      navigate(returnTo, { replace: true, state: { message } });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiRequestError && error.status === 403) setForbidden(true);
      else if (error instanceof ApiRequestError && error.status === 404 && movieId
        && (error.apiError?.code === 'TITLE_NOT_FOUND' || error.apiError?.code === 'MOVIE_NOT_FOUND')) setMissing(true);
      else if (error instanceof AuthenticationSupersededError) setGeneralErrors([strings.catalog.sessionChanged]);
      else {
        const failure = mapMovieFormError(error, values);
        setServerErrors(failure.fields);
        if (error instanceof ApiRequestError && error.apiError?.code === 'GENRE_NOT_FOUND') {
          void catalog.refetch();
        }
        if (conflict(error) || uncertain(error)) {
          setDraft({ ...formState, review: conflict(error) ? 'conflict' : 'unknown' });
        } else setGeneralErrors(failure.general);
      }
      focusSummary();
    } finally {
      sync.resume();
      inFlight.current = false;
    }
  };

  if (forbidden) return <ForbiddenPage />;
  // Keep a pending reference POST mounted while the editor is concealed for revalidation.
  const conceal = referencePending && sync.checkingWrite;
  if (sync.hidden && !conceal) return <>{sync.panel}</>;
  if (missing) return <NotFoundPage title={strings.catalog.titleMissing}
    description={strings.catalog.titleMissingDescription}
    link={{ to: '/admin/titles', label: strings.catalog.backToTitles }} />;

  const guard = <UnsavedMovieChanges allowNavigation={allowNavigation} dirty={dirty} pending={pending}
    onKeep={keep} onDiscard={() => sync.remove()} />;
  if (checkReferences) return <>
    {sync.panel}
    {guard}
    {referenceFailure ? <ErrorState error={referenceFailure.error} title={r.loadFailed}
      onRetry={() => setReferenceFailure(undefined)} /> : <LoadingState label={strings.admin.loading} />}
  </>;

  async function readLatest() {
    const latest = movieId ? movieDetailToForm(await getAdminMovie(apiClient, movieId)) : createEmptyMovieForm();
    const genres = await listAdminGenres(apiClient);
    const people = await refreshCredits(apiClient, values.people, latest.people);
    const candidate = {
      ...values, people, genres: values.genres.map(item => genres.find(g => g.id === item.id) ?? item)
    };
    const invalid = candidate.genres.some(item => !genres.some(g => g.id === item.id));
    if (candidate.franchiseId) {
      candidate.franchiseOrderVersion = candidate.franchiseId === latest.franchiseId
        ? latest.franchiseOrderVersion : (await getFranchise(apiClient, candidate.franchiseId)).orderVersion;
    }
    const matches: string[] = [];
    if (!movieId && review === 'unknown') {
      for (let page = 0; ; page += 1) {
        const list = await listAdminMovies(apiClient, { page, size: 100, status: null, sort: 'latest' });
        matches.push(...list.items.filter(item => item.slug === values.slug || item.title === values.title)
          .map(item => [item.title, item.slug, item.id, item.version].join(' · ')));
        if (page + 1 >= list.page.totalPages) break;
      }
    }
    return { latest, candidate, invalid, matches };
  }
  function rebase(latest: MovieFormValues, next: MovieFormValues) {
    setDraft({ ...formState, values: next, base: latest, review: undefined, slugEdited: true });
    discard();
    setApplied(true);
    setClientErrors({});
    setServerErrors({});
    setGeneralErrors([]);
    void catalog.refetch();
    requestAnimationFrame(() => document.getElementById('movie-title')?.focus());
  }

  const field = (
    name: 'title' | 'slug' | 'description' | 'releaseYear' | 'maturityRating' | 'status',
    label: string,
    control?: (attributes: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode
  ) => (
    <Field id={`movie-${name}`} label={label} error={errors[name]}
      help={name === 'slug' && !errors.slug ? movieId ? t.existingCode : t.codeHelp : undefined}>{attributes =>
      control?.(attributes) ?? <TextInput {...attributes} name={name} onBlur={() => validateField(name)}
        onChange={event => update({ [name]: event.target.value })}
        type="text" inputMode={name === 'releaseYear' ? 'numeric' : undefined} value={values[name]} />
    }</Field>
  );

  return (
    <section className="min-w-0 max-w-5xl">
      {sync.panel}
      {!conceal && guard}
      {session.restored && !applied && <p role="status">{r.restored}</p>}
      {applied && !review && <p role="status">{r.applied}</p>}
      {review && <RevisionReview mode={review} read={readLatest}>
        {({ latest, candidate, invalid, matches }, confirmed) => <>
          {!!movieId && <p>{r.version(base.version!)} → {latest.version}</p>}
          {invalid && <p role="alert">{r.missingGenre}</p>}
          {!movieId && <>
            <p>{r.checkList}</p>
            <ul>{matches.map(match => <li key={match}>{match}</li>)}</ul>
            <LinkButton to="/admin/titles" target="_blank" rel="noopener" variant="secondary">
              {studio.checkLibrary}
            </LinkButton>
          </>}
          <Compare base={base} mine={candidate} latest={latest} confirmed={confirmed}
            discard={async () => {
              if (await sync.remove()) rebase(latest, latest);
            }} apply={next => rebase(latest, next)}
            fields={[
              { label: strings.catalog.title, keys: ['title'] },
              { label: strings.admin.slug, keys: ['slug'] },
              { label: strings.catalog.description, keys: ['description'] },
              { label: strings.catalog.optionalYear, keys: ['releaseYear'] },
              { label: strings.catalog.maturity, keys: ['maturityRating'] },
              { label: strings.catalog.status, keys: ['status'] },
              { label: strings.admin.titleType, keys: ['contentType', 'expectedEpisodeCount', 'expectationChanged'],
                render: row => [row.contentType ?? 'MOVIE', row.expectedEpisodeCount,
                  row.expectationChanged && r.explicitCount].filter(Boolean).join(' · ') },
              { label: strings.admin.franchises,
                keys: ['franchiseId', 'franchiseOrder', 'franchiseOrderVersion', 'franchiseRole', 'roleChanged', 'partLabel'],
                render: row => [row.franchiseId, row.franchiseOrder, row.franchiseRole,
                  row.roleChanged && (row.franchiseRole ? r.explicitRole : strings.admin.resetRole),
                  row.partLabel, row.franchiseOrderVersion].filter(Boolean).join(' · ') },
              { label: strings.catalog.formClassification, keys: ['genres'], blocked: invalid,
                identity: row => row.genres.map(genre => [genre.id, genre.name]),
                render: row => row.genres.map(genre => genre.name + ' · ' + genre.id).join('\n') },
              { label: strings.catalog.formCredits, keys: ['people'],
                identity: row => row.people.map(p => [p.personId, p.name, p.role, p.createUnknown]),
                render: row => row.people.map(p => [p.name, p.role, p.personId,
                  p.createUnknown && r.personUnknown].filter(Boolean).join(' · ')).join('\n') }
            ]} />
        </>}
      </RevisionReview>}
      {!movieId && <h1 className="text-page font-semibold text-text">{strings.catalog.newTitle}</h1>}
      <form className={conceal ? 'hidden' : 'mt-2 grid grid-cols-1 gap-6'} noValidate
        onSubmit={(event) => void submit(event)}>
        {hasSubmitted && (Object.keys(errors).length || generalErrors.length) ? (
          <div className="rounded-panel border border-danger bg-raised p-4" ref={summaryRef} role="alert" tabIndex={-1}>
            <h2 className="font-semibold">{strings.catalog.titleSaveFailed}</h2>
            <ul className="mt-2 list-inside list-disc">
              {Object.entries(errors).map(([name, message]) => <li key={name}>
                <a className="inline-flex min-h-6 min-w-6 items-center font-semibold underline"
                  href={`#${fieldId(name)}`}
                  onClick={event => {
                    event.preventDefault();
                    document.getElementById(fieldId(name))?.focus();
                  }}>{message}</a>
              </li>)}
              {generalErrors.map((message, index) => <li key={index}>{message}</li>)}
            </ul>
          </div>
        ) : null}
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={blocked}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formBasics}</legend>
          <Field id="movie-contentType" label={strings.admin.titleType} error={errors.contentType}>{props =>
            // The status is never changed for the admin: switching the type back must not leave a film unpublished.
            <Select {...props} value={values.contentType ?? 'MOVIE'}
              onChange={event => update({ contentType: event.target.value })}>
              {CONTENT_TYPES.filter(type => !movieId || type !== 'MOVIE' || base.contentType === 'MOVIE').map(type => <option key={type} value={type}>{strings.contentTypes[type]}</option>)}
              {values.contentType === 'UNKNOWN' && <option value="UNKNOWN">{strings.common.unknown}</option>}
            </Select>}
          </Field>
          {field('title', strings.catalog.title)}
          {field('slug', strings.admin.slug)}
          {field('description', strings.catalog.description, attributes => (
            <TextArea
              {...attributes}
              aria-describedby={[attributes['aria-describedby'], 'movie-description-count'].filter(Boolean).join(' ')}
              name="description"
              onBlur={() => validateField('description')}
              onChange={(event) => update({ description: event.target.value })}
              rows={6}
              value={values.description}
            />
          ))}
          <p className="-mt-4 text-metadata text-text-muted" id="movie-description-count">
            {strings.catalog.characterCount([...trimCatalogText(values.description)].length, 5000)}
          </p>
          {field('releaseYear', strings.catalog.optionalYear)}
        </fieldset>
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={blocked}>
          <legend className="mb-4 text-xl font-semibold">{film ? studio.franchise : studio.parts}</legend>
          {!film && <Field id="movie-expectedEpisodeCount" label={strings.series.expected}
            help={studio.expected} error={errors.expectedEpisodeCount}>{props =>
              <TextInput {...props} inputMode="numeric" value={values.expectedEpisodeCount ?? ''}
                onChange={event => update({ expectedEpisodeCount: event.target.value, expectationChanged: true })} />}
          </Field>}
          <Field id="movie-partLabel" label={strings.admin.partLabel} help={t.partHelp} error={errors.partLabel}>{props =>
            <TextInput {...props} maxLength={100} value={values.partLabel ?? ''}
              onChange={event => update({ partLabel: event.target.value || null })} />}
          </Field>
          <Field id="movie-franchiseId" label={strings.admin.franchises} help={t.franchiseHelp} error={errors.franchiseId}>{props =>
            <Select {...props} value={values.franchiseId ?? ''} onFocus={() => setLoadFranchises(true)}
              onChange={event => {
                const franchiseId = event.target.value;
                const same = franchiseId === base.franchiseId;
                update({ franchiseId, franchiseOrder: same ? base.franchiseOrder : '',
                  franchiseOrderVersion: same ? base.franchiseOrderVersion : undefined,
                  franchiseRole: same ? base.franchiseRole : null, roleChanged: undefined });
              }}>
              <option value="">{strings.admin.noFranchise}</option>
              {initialValues.franchiseId && !franchises.data?.items.some(item => item.id === initialValues.franchiseId)
                && <option value={initialValues.franchiseId}>{initialFranchise}</option>}
              {franchises.data?.items.map(item =>
                <option key={item.id} value={item.id}>{item.name} · {item.slug}</option>)}
            </Select>}
          </Field>
          {loadFranchises && franchises.isFetching && <LoadingState label={strings.admin.loading} />}
          {loadFranchises && franchises.isError && <ErrorState error={franchises.error} title={strings.admin.loadError}
            onRetry={() => void franchises.refetch()} />}
          {values.franchiseId && !values.franchiseOrderVersion && (destination.isError ?
            <ErrorState error={destination.error} title={strings.admin.loadError}
              onRetry={() => void destination.refetch()} /> : <LoadingState label={strings.admin.loading} />)}
          {values.franchiseId && <Field id="movie-franchiseOrder" label={strings.admin.partOrder} help={t.orderHelp}
            error={errors.franchiseOrder}>{props => <TextInput {...props} inputMode="numeric"
              disabled={blocked || !values.franchiseOrderVersion} value={values.franchiseOrder ?? ''} onChange={event => update({ franchiseOrder: event.target.value })} />}
          </Field>}
          {values.franchiseId && <div className="grid gap-3">
            <Field id="movie-franchiseRole" label={strings.admin.partRole} error={errors.franchiseRole}
              help={strings.admin.partRoleHelp}>{props =>
                <Select {...props} value={values.franchiseRole ?? 'MAIN'} onChange={event => {
                  const role = partRoles.find(candidate => candidate === event.target.value);
                  if (role) update({ franchiseRole: role, roleChanged: true });
                }}>
                  {partRoles.map(role => <option key={role} value={role}>{strings.partRoles[role]}</option>)}
                </Select>}
            </Field>
            <div><Button variant="secondary" onClick={() => update({ franchiseRole: null, roleChanged: true })}>
              {strings.admin.resetRole}
            </Button></div>
            <ul className="grid gap-1 text-metadata text-text-muted md:grid-cols-2">
              {partRoles.map(role => <li key={role}><strong>{strings.partRoles[role]}</strong>
                {' · '}{strings.partDescriptions[role]}</li>)}
            </ul>
          </div>}
        </fieldset>
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={blocked}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formClassification}</legend>
          {field('maturityRating', strings.catalog.maturity, attributes => <Select
            {...attributes}
            name="maturityRating"
            onBlur={() => validateField('maturityRating')}
            onChange={(event) => update({ maturityRating: event.target.value })}
            value={values.maturityRating}
          >
            <option value="">{strings.catalog.unclassified}</option>
            {MATURITY_RATINGS.map(rating => <option key={rating} value={rating}>{rating}</option>)}
            {values.maturityRating === 'UNKNOWN'
              ? <option value="UNKNOWN">{strings.catalog.unknownMaturity}</option> : null}
          </Select>)}
          <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) validateField('genres'); }}><GenreEditor key={editorKey} disabled={blocked} errors={errors} onChange={(genres) => update({ genres })} initialDraft={genreDraft}
              initialUnknown={formState.genreUnknown}
              beforeCreate={() => sync.preserve({ ...formState, genreUnknown: true })}
              onPending={referenceBusy}
              onDraftChange={(genreDraft, genreUnknown) => setDraft(current => ({
                ...current, genreDraft, genreUnknown
              }))} onForbidden={() => setForbidden(true)} value={values.genres} /></div>
        </fieldset>
        <fieldset className="admin-block grid grid-cols-1 gap-5" id="credits" tabIndex={-1} disabled={blocked}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formCredits}</legend>
          <div onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) validateField('people');
          }}>
            <CreditsEditor disabled={blocked} errors={errors} onChange={people => update({ people })}
              onForbidden={() => setForbidden(true)} value={values.people} onPending={referenceBusy}
              beforeCreate={key => sync.preserve({ ...formState, values: {
                ...values, people: values.people.map(row => row.key === key ? { ...row, createUnknown: true } : row)
              } })} />
          </div>
        </fieldset>
        <fieldset className="grid gap-4" disabled={blocked}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formPublishing}</legend>
          {initialStatus === 'ARCHIVED' ? <p>{strings.catalog.archivedHelp}</p> : null}
          {field('status', strings.catalog.status, attributes => <Select
            {...attributes}
            name="status"
            onBlur={() => validateField('status')}
            onChange={(event) => update({ status: event.target.value })}
            value={values.status}
          >
            <option value="DRAFT">{strings.catalog.draft}</option>
            {initialStatus === 'PUBLISHED' && <option value="PUBLISHED">{strings.catalog.published}</option>}
            {initialStatus === 'ARCHIVED' ? <option value="ARCHIVED">{strings.catalog.archivedCurrent}</option> : null}
            {values.status === 'UNKNOWN' ? <option value="UNKNOWN">{strings.catalog.unknownStatus}</option> : null}
          </Select>)}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={pending} disabled={blocked} type="submit">
            {pending ? strings.common.saving : movieId ? strings.common.saveChanges
              : values.status === 'DRAFT' ? studio.draftBack : strings.catalog.createTitle}
          </Button>
          {!movieId && values.status === 'DRAFT' && <Button disabled={blocked}
            type="submit" value="continue" variant="secondary">
            {film ? studio.draftMovie : studio.draftSeries}
          </Button>}
          {pending ? <span role="status">{strings.catalog.savingTitle}</span>
            : <LinkButton variant="secondary" to={returnTo}>{strings.common.cancel}</LinkButton>}
        </div>
      </form>
    </section>
  );
}

function fieldId(field: string): string {
  if (field.startsWith('genres')) return 'movie-genres';
  const credit = /^people\[(\d+)\](?:\.(personId|name|role))?$/.exec(field);
  if (credit) return `movie-people-${credit[1]}-${credit[2] === 'role' ? 'role' : 'personId'}`;
  return `movie-${field}`;
}

function formSnapshot(values: MovieFormValues): string {
  // JSONB may return object keys in a different order. Only array order is meaningful to the editor.
  return JSON.stringify({ ...values, people: values.people.map(({ key: _key, ...credit }) => credit) },
    (_, value) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
}

function formFieldValue(values: MovieFormValues, field: string): unknown {
  const genre = /^genres\[(\d+)\]$/.exec(field);
  if (genre) return values.genres[Number(genre[1])];
  const credit = /^people\[(\d+)\](?:\.(personId|name|role))?$/.exec(field);
  if (credit) {
    const row = values.people[Number(credit[1])];
    return credit[2] ? row?.[credit[2] as 'personId' | 'name' | 'role'] : row;
  }
  return values[field as keyof MovieFormValues];
}
