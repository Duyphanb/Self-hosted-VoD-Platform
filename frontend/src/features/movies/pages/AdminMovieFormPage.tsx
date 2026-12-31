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
import { ApiRequestError, AuthenticationSupersededError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { slugify } from '../../../lib/slug';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { useApiClient } from '../../auth/AuthContext';
import { createMovie, updateMovie, type UpsertMovieRequest } from '../adminMoviesApi';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { TitleArtwork } from '../components/TitleArtwork';
import { CreditsEditor } from '../components/CreditsEditor';
import { GenreEditor } from '../components/GenreEditor';
import { UnsavedMovieChanges } from '../components/UnsavedMovieChanges';
import { createEmptyMovieForm, mapMovieFormError, movieDetailToForm, toMoviePayload, trimCatalogText, validateMovieForm,
  type MovieFormErrors, type MovieFormValues } from '../movieFormModel';
import { CONTENT_TYPES, MATURITY_RATINGS, movieKeys, type MovieDetail } from '../moviesApi';
import { franchiseKey, listFranchises, partRoles } from '../catalogAdminApi';
import { useAdminMovieDetail } from '../adminMovieQueries';


export function AdminMovieFormPage() {
  const movieId = useParams().movieId;
  return movieId === undefined
    ? <MovieForm initialValues={createEmptyMovieForm()} key="new" />
    : <EditMovieRequest key={movieId.toLowerCase()} movieId={movieId.toLowerCase()} />;
}

function EditMovieRequest({ movieId }: { movieId: string }) {
  const { data, error, isError, isFetching, isFetchedAfterMount, isSuccess, refetch } = useAdminMovieDetail(movieId, { refetchOnMount: 'always' });
  const { hash, key } = useLocation();
  const [initialMovie, setInitialMovie] = useState<MovieDetail | null>(null);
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

interface FormState { values: MovieFormValues; slugEdited: boolean }
function formReducer(state: FormState, patch: Partial<MovieFormValues>): FormState {
  const values = { ...state.values, ...patch };
  const slugEdited = state.slugEdited || patch.slug !== undefined;
  if (patch.title !== undefined && !slugEdited) values.slug = slugify(patch.title);
  return { values, slugEdited };
}

function MovieForm({ initialValues, movieId, initialFranchise }: {
  initialValues: MovieFormValues;
  movieId?: string;
  initialFranchise?: string;
}) {
  const [initialSnapshot] = useState(() => formSnapshot(initialValues));
  const [initialStatus] = useState(initialValues.status);
  const [formState, change] = useReducer(formReducer, { values: initialValues, slugEdited: movieId !== undefined });
  const { values } = formState;
  const [clientErrors, setClientErrors] = useState<MovieFormErrors>({});
  const [serverErrors, setServerErrors] = useState<MovieFormErrors>({});
  const errors = { ...clientErrors, ...serverErrors };
  const touchedCredits = useRef(new Set<string>());
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  const [genreDraft, setGenreDraft] = useState(false);
  const [summaryRevision, focusSummary] = useReducer((revision: number) => revision + 1, 0);
  const [unknown, setUnknown] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [missing, setMissing] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const allowNavigation = useRef(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const [loadFranchises, setLoadFranchises] = useState(false);
  const franchises = useQuery({
    queryKey: franchiseKey,
    queryFn: ({ signal }) => listFranchises(apiClient, signal),
    enabled: loadFranchises
  });
  const film = !values.contentType || values.contentType === 'MOVIE';
  const navigate = useNavigate();
  const { back: returnTo } = adminTitleNavigation(useLocation().state, initialValues.franchiseId);
  const dirty = formSnapshot(values) !== initialSnapshot || genreDraft;
  const mutation = useMutation({
    mutationFn: async (payload: UpsertMovieRequest) => {
      // Accepted writes must still update caches when the page unmounts (e.g. session revocation).
      const saved = movieId ? await updateMovie(apiClient, movieId, payload) : await createMovie(apiClient, payload);
      await queryClient.cancelQueries({ queryKey: movieKeys.adminDetail(saved.id), exact: true });
      queryClient.setQueryData(movieKeys.adminDetail(saved.id), saved);
      void queryClient.invalidateQueries({ queryKey: movieKeys.all });
      void queryClient.invalidateQueries({ queryKey: franchiseKey });
      return saved;
    }
  });
  const pending = mutation.isPending;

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
    change(patch);
    setClientErrors(keepUnchanged);
    setServerErrors(keepUnchanged);
  };

  const validateField = (field: string) => {
    const validation = validateMovieForm(values);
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
    if (inFlight.current || unknown) return;
    const next = !movieId && values.status === 'DRAFT'
      && (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
    setHasSubmitted(true);
    const validation = validateMovieForm(values);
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
      const saved = await mutation.mutateAsync(toMoviePayload(values));
      if (!mounted.current) return;
      if (next && (saved.status !== 'DRAFT' || saved.contentType !== (values.contentType ?? 'MOVIE'))) {
        setUnknown(true);
        setGeneralErrors([studio.createUnknown]);
        focusSummary();
        return;
      }
      allowNavigation.current = true;
      if (next) {
        navigate(`/admin/titles/${saved.id}/${film ? 'video' : 'episodes'}`, {
          replace: true, state: { returnTo }
        });
        return;
      }
      const message = movieId ? strings.catalog.updated : strings.catalog.created;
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
        const uncertain = !movieId && (!(error instanceof ApiRequestError)
          || error.status >= 500 || error.status === 408);
        setUnknown(uncertain);
        setGeneralErrors(uncertain ? [studio.createUnknown] : failure.general);
      }
      focusSummary();
    } finally {
      inFlight.current = false;
    }
  };

  if (forbidden) return <ForbiddenPage />;
  if (missing) return <NotFoundPage title={strings.catalog.titleMissing}
    description={strings.catalog.titleMissingDescription}
    link={{ to: '/admin/titles', label: strings.catalog.backToTitles }} />;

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
      <UnsavedMovieChanges allowNavigation={allowNavigation} dirty={dirty} pending={pending} />
      {!movieId && <h1 className="text-page font-semibold text-text">{strings.catalog.newTitle}</h1>}
      <form className="mt-2 grid grid-cols-1 gap-6" noValidate onSubmit={(event) => void submit(event)}>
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
            {unknown && <div className="mt-3 flex flex-wrap gap-2">
              <LinkButton to="/admin/titles" target="_blank" rel="noopener" variant="secondary">
                {studio.checkLibrary}
              </LinkButton>
              <Button onClick={() => {
                setUnknown(false);
                setGeneralErrors([]);
              }}>{studio.checked}</Button>
            </div>}
          </div>
        ) : null}
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={pending}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formBasics}</legend>
          <Field id="movie-contentType" label={strings.admin.titleType} error={errors.contentType}>{props =>
            // The status is never changed for the admin: switching the type back must not leave a film unpublished.
            <Select {...props} value={values.contentType ?? 'MOVIE'}
              onChange={event => update({ contentType: event.target.value })}>
              {CONTENT_TYPES.map(type => <option key={type} value={type}>{strings.contentTypes[type]}</option>)}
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
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={pending}>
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
                const same = franchiseId === initialValues.franchiseId;
                update({ franchiseId, franchiseOrder: same ? initialValues.franchiseOrder : '',
                  franchiseRole: same ? initialValues.franchiseRole : null, roleChanged: undefined });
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
          {values.franchiseId && <Field id="movie-franchiseOrder" label={strings.admin.partOrder} help={t.orderHelp}
            error={errors.franchiseOrder}>{props => <TextInput {...props} inputMode="numeric"
              value={values.franchiseOrder ?? ''} onChange={event => update({ franchiseOrder: event.target.value })} />}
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
        <fieldset className="admin-block grid grid-cols-1 gap-5" disabled={pending}>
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
          <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) validateField('genres'); }}><GenreEditor disabled={pending} errors={errors} onChange={(genres) => update({ genres })} onDraftChange={setGenreDraft} onForbidden={() => setForbidden(true)} value={values.genres} /></div>
        </fieldset>
        <fieldset className="admin-block grid grid-cols-1 gap-5" id="credits" tabIndex={-1} disabled={pending}>
          <legend className="mb-4 text-xl font-semibold">{strings.catalog.formCredits}</legend>
          <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) validateField('people'); }}><CreditsEditor disabled={pending} errors={errors} onChange={(people) => update({ people })} onForbidden={() => setForbidden(true)} value={values.people} /></div>
        </fieldset>
        <fieldset className="grid gap-4" disabled={pending}>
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
            <option value="PUBLISHED">{strings.catalog.published}</option>
            {initialStatus === 'ARCHIVED' ? <option value="ARCHIVED">{strings.catalog.archivedCurrent}</option> : null}
            {values.status === 'UNKNOWN' ? <option value="UNKNOWN">{strings.catalog.unknownStatus}</option> : null}
          </Select>)}
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={pending} disabled={unknown} type="submit">
            {pending ? strings.common.saving : movieId ? strings.common.saveChanges
              : values.status === 'DRAFT' ? studio.draftBack : strings.catalog.createTitle}
          </Button>
          {!movieId && values.status === 'DRAFT' && <Button disabled={pending || unknown}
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
  return JSON.stringify({ ...values, people: values.people.map(({ key: _key, ...credit }) => credit) });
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
