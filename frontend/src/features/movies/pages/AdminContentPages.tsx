import { workspace as t } from '../../../strings/adminWorkspace';
import { studio } from '../../../strings/encodingStudio';
import { queue } from '../../../strings/encoding';
import { queueLink } from '../encodingQueue';
import { OrderControls } from '../../../components/OrderControls';
import { AdminPoster } from '../components/AdminPoster';
import { AdminTitleHeader } from '../components/AdminTitleHeader';
import { UnsavedMovieChanges } from '../components/UnsavedMovieChanges';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { lazy, Suspense, useContext, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, UNSAFE_DataRouterContext, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { Field, Select, StatusBadge, TextArea, TextInput } from '../../../components/Primitives';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { slugify } from '../../../lib/slug';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { useApiClient } from '../../auth/AuthContext';
import {
  episodeKey, episodePath, episodesPath, franchiseKey, franchisesPath, getFranchise, listFranchises, loadAll,
  movedOrder, writeCatalog, type AdminEpisode, type EpisodeInput, type FranchiseInput
} from '../catalogAdminApi';
import { BulkEpisodes } from '../components/BulkEpisodes';
import { useAdminMovieDetail } from '../adminMovieQueries';
import { getMovie, movieKeys, UNKNOWN_ENUM_VALUE, VIDEO_ASSET_STATUSES, type MovieStatus } from '../moviesApi';


const VietsubPanel = lazy(() => import('../vietsub/VietsubPanel'));

class StalePosition extends Error {}

function CatalogSaveError({ error }: { error: unknown }) {
  return error instanceof StalePosition
    ? <p role="alert" className="text-amber-200">{t.positionChanged}</p>
    : <ErrorState error={error} title={strings.admin.saveError} />;
}

function useCatalogMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: franchiseKey }),
      queryClient.invalidateQueries({ queryKey: episodeKey }),
      queryClient.invalidateQueries({ queryKey: movieKeys.all })
    ]),
    onError: error => {
      const code = error instanceof ApiRequestError ? error.apiError?.code : undefined;
      if (error instanceof StalePosition || code === 'FRANCHISE_ORDER_CONFLICT' || code === 'EPISODE_ORDER_CONFLICT') {
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: franchiseKey }),
          queryClient.invalidateQueries({ queryKey: episodeKey })
        ]);
      }
    }
  });
}

export function AdminFranchisesPage() {
  const apiClient = useApiClient();
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: franchiseKey,
    queryFn: ({ signal }) => listFranchises(apiClient, signal)
  });
  const mutation = useCatalogMutation();
  const create = async (form: FormData) => {
    try {
      await mutation.mutateAsync(() => writeCatalog(apiClient, 'POST', franchisesPath, franchiseInput(form)));
      setCreating(false);
    } catch {
      // The form stays mounted so the administrator can correct the draft.
    }
  };
  return <section className="grid gap-4">
    <h1 className="text-page font-semibold">{strings.admin.franchises}</h1>
    {!creating && <div><Button onClick={() => setCreating(true)}>{strings.admin.newFranchise}</Button></div>}
    {creating && <FranchiseEditor pending={mutation.isPending} save={create}
      cancel={() => {
        mutation.reset();
        setCreating(false);
      }} />}
    {mutation.isError && <CatalogSaveError error={mutation.error} />}
    {query.isPending && <LoadingState label={strings.admin.loading} />}
    {query.isError && <ErrorState error={query.error} title={strings.admin.loadError}
      onRetry={() => void query.refetch()} />}
    {query.data && (query.data.items.length === 0 ? <p>{strings.admin.empty}</p> :
      <ul className="divide-y divide-line">
        {query.data.items.map(item => <li key={item.id} className="flex items-center justify-between gap-3 py-3">
          <div className="grid min-w-0 gap-1">
            <Link className="inline-flex min-h-7 items-center font-semibold text-accent hover:underline" to={`${franchisesPath}/${item.id}`}>{item.name}</Link>
            <span className="text-sm text-text-muted">{item.slug}</span>
          </div>
          <StatusBadge>{strings.catalogStatuses[item.status]}</StatusBadge>
        </li>)}
      </ul>)}
  </section>;
}

export function AdminFranchisePage() {
  const id = useParams().franchiseId ?? '';
  if (!isCanonicalUuid(id)) return <NotFoundPage />;
  return <FranchiseDetails key={id} id={id} />;
}

function FranchiseDetails({ id }: { id: string }) {
  const apiClient = useApiClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState(false);
  const path = `${franchisesPath}/${id}`;
  const query = useQuery({
    queryKey: [...franchiseKey, id],
    queryFn: ({ signal }) => getFranchise(apiClient, id, signal)
  });
  const mutation = useCatalogMutation();
  if (query.isPending) return <LoadingState label={strings.admin.loading} />;
  if (!query.data) {
    return <ErrorState error={query.error} title={strings.admin.loadError} onRetry={() => void query.refetch()} />;
  }
  const { franchise, items } = query.data;
  const save = async (form: FormData) => {
    try {
      await mutation.mutateAsync(() => writeCatalog(apiClient, 'PUT', path, franchiseInput(form)));
      setEditing(false);
    } catch {
      // Preserve the form values on failure.
    }
  };
  return <section className="grid gap-4">
    <div><LinkButton variant="secondary" to={franchisesPath}>{strings.admin.franchises}</LinkButton></div>
    <h1 className="text-page font-semibold" ref={heading} tabIndex={-1}>{franchise.name}</h1>
    {editing ? <FranchiseEditor current={franchise} pending={mutation.isPending} save={save}
      cancel={() => {
        mutation.reset();
        setEditing(false);
      }} /> : <div className="flex flex-wrap items-center gap-3">
      <StatusBadge>{strings.catalogStatuses[franchise.status]}</StatusBadge>
      <Button variant="secondary" disabled={mutation.isPending} onClick={() => setEditing(true)}>
        {strings.admin.edit}
      </Button>
      <ArchiveButton text={strings.admin.archiveFranchise} disabled={mutation.isPending}
        archived={franchise.status === 'ARCHIVED'} successFocus={heading}
        archive={() => mutation.mutateAsync(() => writeCatalog(apiClient, 'DELETE', path))} />
    </div>}
    {franchise.description && !editing && <p className="whitespace-pre-line">{franchise.description}</p>}
    {mutation.isError && <CatalogSaveError error={mutation.error} />}
    <h2 className="text-xl font-semibold">{strings.admin.parts}</h2>
    {items.length === 0 && <p>{strings.admin.empty}</p>}
    <ul className="divide-y divide-line">
      {items.map((item, index) => <li key={item.id} className="flex flex-wrap items-center gap-3 py-3">
        <AdminPoster movie={item} />
        <div className="grid min-w-0 flex-1 gap-1">
          <Link className="inline-flex min-h-7 items-center font-semibold text-accent hover:underline" state={{ series: id }}
            to={`/admin/titles/${item.id}/edit`}>{item.title}</Link>
          <span className="text-sm text-text-muted">{[item.releaseYear, item.slug].filter(Boolean).join(' · ')}</span>
        </div>
        <StatusBadge>{strings.partRoles[item.franchiseRole]}</StatusBadge>
        <StatusBadge>{strings.catalogStatuses[item.status]}</StatusBadge>
        <OrderControls index={index} count={items.length} label={[item.title, item.slug].filter(Boolean).join(' · ')}
          save="immediate" disabled={mutation.isPending || editing} onMove={offset => mutation.mutate(() => moveInCurrentOrder(
            async () => (await getFranchise(apiClient, id)).items.map(part => part.id), item.id, index, offset,
            ids => writeCatalog(apiClient, 'PUT', `${path}/titles/order`, { ids })))} />
      </li>)}
    </ul>
  </section>;
}

function FranchiseEditor({ current, pending, save, cancel }: {
  current?: FranchiseInput;
  pending: boolean;
  save: (form: FormData) => Promise<void>;
  cancel: () => void;
}) {
  const [name, setName] = useState(current?.name ?? '');
  const [slug, setSlug] = useState<string | null>(current?.slug ?? null);
  const [dirty, setDirty] = useState(false);
  return <form onChange={() => setDirty(true)} onSubmit={event => submitForm(event, save)}>
    <DraftGuard dirty={dirty} pending={pending} />
    <fieldset className="grid gap-4 rounded-panel border border-line p-4" disabled={pending}>
      <legend>{current ? strings.admin.editFranchise : strings.admin.newFranchise}</legend>
      <Field id="franchise-name" label={strings.admin.name}>{props => <TextInput {...props} name="name" required
        maxLength={255} value={name} onChange={event => setName(event.target.value)} />}</Field>
      <Field id="franchise-slug" label={t.seriesCode}>{props => <TextInput {...props} name="slug" required
        maxLength={255} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug ?? slugify(name)}
        onChange={event => setSlug(event.target.value)} />}</Field>
      <Field id="franchise-description" label={strings.admin.description}>
        {props => <TextArea {...props} name="description"
        maxLength={5000} defaultValue={current?.description ?? ''} />}</Field>
      <StatusField value={current?.status ?? 'DRAFT'} />
      <FormActions pending={pending} cancel={cancel} />
    </fieldset>
  </form>;
}

export function AdminEpisodesPage() {
  const titleId = useParams().movieId ?? '';
  if (!isCanonicalUuid(titleId)) return <NotFoundPage />;
  return <Episodes key={titleId} titleId={titleId} />;
}

function Episodes({ titleId }: { titleId: string }) {
  const apiClient = useApiClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [batch, setBatch] = useState(false);
  const requested = params.get('episode');
  const mode = params.get('mode') === 'review' ? 'review' : 'preview';
  const focusAfterClose = useRef<string>();
  const show = (episode: string, next: 'preview' | 'review') => {
    const state = requested ? location.state : { ...location.state, episodeList: titleId };
    setParams({ episode, mode: next }, { replace: !!requested, state });
  };
  const [selection, setEditing] = useState<string | null>(null);
  const [created, setCreated] = useState('');
  const [reconciling, setReconciling] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const title = useAdminMovieDetail(titleId);
  // Admin READY includes private and unreviewed assets. Only the viewer projection counts releases.
  const viewer = useQuery({
    queryKey: movieKeys.detail(titleId),
    queryFn: ({ signal }) => getMovie(apiClient, titleId, signal),
    enabled: title.data?.status === 'PUBLISHED' && title.data.contentType !== 'MOVIE',
    retry: false,
    refetchOnMount: 'always'
  });
  const path = episodesPath(titleId);
  const query = useQuery({
    queryKey: [...episodeKey, titleId],
    queryFn: ({ signal }) => loadAll<AdminEpisode>(apiClient, episodesPath(titleId), signal)
  });
  const mutation = useCatalogMutation();
  const save = async (form: FormData) => {
    try {
      await mutation.mutateAsync(() => editing && editing !== 'new'
        ? writeCatalog(apiClient, 'PUT', episodePath(editing), episodeInput(form))
        : writeCatalog(apiClient, 'POST', path, episodeInput(form)));
      setEditing(null);
    } catch {
      // Preserve the form values on failure.
    }
  };
  const match = query.data?.items.find(item => item.id === requested && item.titleId === titleId);
  const active = match?.currentReadyAssetId ? match : undefined;
  // Keep the mounted review on a transient refresh error, but never after losing access.
  const denial = [title.error, query.error].find(error =>
    error instanceof ApiRequestError && [401, 403, 404].includes(error.status));
  useLayoutEffect(() => {
    if (!focusAfterClose.current || batch || requested) return;
    (document.getElementById(focusAfterClose.current) ?? heading.current)?.focus();
    focusAfterClose.current = undefined;
  }, [batch, requested]);
  if (title.isPending || query.isPending) return <LoadingState label={strings.admin.loading} />;
  if (denial || !title.data || !query.data) {
    return <ErrorState error={denial ?? title.error ?? query.error} title={strings.admin.loadError}
      onRetry={() => {
        void title.refetch();
        void query.refetch();
      }} />;
  }
  if (title.data.id !== titleId) return <NotFoundPage />;
  const { origin } = adminTitleNavigation(location.state, title.data.franchise?.id);
  const parentTitle = title.data.title;
  const parentDetails = strings.admin.uploadParentDetails(title.data);
  const film = title.data.contentType === 'MOVIE';
  const editing = film && selection === 'bulk' ? null : selection;
  const items = query.data.items;
  const cancel = () => {
    mutation.reset();
    setEditing(null);
  };
  const refresh = async (reopen?: (items: AdminEpisode[]) => void) => {
    const [current, latest] = await Promise.all([
      title.refetch({ throwOnError: true }), query.refetch({ throwOnError: true })
    ]);
    if (current.data?.contentType === 'MOVIE') cancel();
    if (latest.data) reopen?.(latest.data.items);
  };
  if (batch || active) {
    const close = () => {
      focusAfterClose.current = batch ? 'vietsub-batch' : `vietsub-${mode}-${requested}`;
      // Pop only an entry we pushed from this list. A direct link may have no local history.
      if (batch) setBatch(false);
      else if (location.state?.episodeList === titleId) navigate(-1);
      else setParams({}, { replace: true, state: origin });
    };
    return <Suspense fallback={<LoadingState label={strings.admin.loading} />}>
      {(title.isError || query.isError) && <ErrorState error={title.error ?? query.error}
        title={strings.admin.loadError} onRetry={() => void refresh().catch(() => undefined)} />}
      <VietsubPanel key={active?.id ?? 'batch'} movieStatus={film ? title.data.status : undefined}
        title={parentTitle} titleCode={title.data.slug} releaseYear={title.data.releaseYear}
        episodes={items} refresh={refresh} mode={active ? mode : undefined}
        onModeChange={active ? next => show(active.id, next) : undefined}
        initial={active} close={close} />
    </Suspense>;
  }
  const last = items[items.length - 1];
  const consistent = !query.isError && !title.isError && items.length === query.data.page.totalElements
    && items.every(item => item.titleId === titleId) && new Set(items.map(item => item.id)).size === items.length;
  const published = consistent ? items.filter(item => item.status === 'PUBLISHED').length : null;
  const playable = () => {
    if (!consistent || title.data.episodeCount !== items.length) return null;
    if (title.data.status === 'DRAFT' || title.data.status === 'ARCHIVED') return 0;
    if (title.data.status !== 'PUBLISHED' || !viewer.isSuccess || viewer.isFetching
      || viewer.data.status !== 'PUBLISHED' || viewer.data.contentType !== title.data.contentType
      || viewer.data.episodeCount !== published) return null;
    return viewer.data.playableEpisodeCount;
  };
  const counts = [
    [studio.planned, title.data.expectedEpisodeCount], [studio.created, consistent ? items.length : null],
    [studio.published, published], [studio.playable, playable()]
  ] as const;
  return <section className="grid min-w-0 grid-cols-1 gap-4">
    <AdminTitleHeader movie={title.data} section="episodes" heading={heading} />
    {requested && <p role="alert" className="text-amber-200">{t.invalid}</p>}
    <h2 className="text-xl font-semibold">{t.video}</h2>
    {!film && <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
      {counts.map(([label, count]) => <div key={label} className="rounded-panel border border-line bg-surface p-3">
        <dt className="text-sm text-text-muted">{label}</dt>
        <dd className="text-xl font-bold">{count ?? queue.missing}</dd>
      </div>)}
    </dl>}
    {!film && !!items.length && !editing && <div>
      <LinkButton to={`/admin/titles/${titleId}/batch`} state={origin}>{studio.batch}</LinkButton>
    </div>}
    {!!title.data.expectedEpisodeCount && query.data.page.totalElements > title.data.expectedEpisodeCount
      && <p role="status" className="text-amber-200">
        {strings.series.warning(query.data.page.totalElements, title.data.expectedEpisodeCount)}
      </p>}
    {!editing && items.some(item => item.currentReadyAssetId) && <div>
      <Button id="vietsub-batch" variant="secondary" onClick={() => setBatch(true)}>
        {strings.vietsubAdmin.batch}
      </Button>
    </div>}
    {created && <p role="status" className="[overflow-wrap:anywhere]">{created}</p>}
    {reconciling && <p role="status">{strings.bulk.reconciling}</p>}
    {(title.isError || query.isError) && <ErrorState error={title.error ?? query.error} title={strings.admin.loadError}
      onRetry={() => {
        void title.refetch();
        void query.refetch();
      }} />}
    {!items.length && !editing && <div className="rounded-panel border border-dashed border-control-boundary p-5">
      <h3 className="font-semibold">{t.first}</h3>
      {!film && <p className="mt-1 text-sm text-text-muted">{t.firstHelp}</p>}
    </div>}
    {!film && (!editing || editing === 'bulk') && <div className="flex flex-wrap items-center gap-3">
      {last && <span className="[overflow-wrap:anywhere]">
        {strings.bulk.current(items.length, last.displayLabel ?? String(last.ordinal))}
      </span>}
      {!editing && <Button onClick={() => setEditing('new')}>{strings.admin.newEpisode}</Button>}
      <Button ref={opener} variant="secondary" aria-expanded={editing === 'bulk'}
        aria-controls={editing === 'bulk' ? 'bulk' : undefined}
        disabled={!!editing || mutation.isPending || reconciling || query.isError || title.isError
          || query.isFetching || title.isFetching || query.isPaused || title.isPaused} onClick={() => {
          setCreated('');
          setEditing('bulk');
        }}>{strings.bulk.open}</Button>
    </div>}
    {!film && editing === 'bulk' && <BulkEpisodes titleId={titleId} title={title.data.title} items={items}
      refresh={refresh}
      close={(success, reconcile) => {
        // Remove the dialog's inert siblings before restoring focus, including in Firefox.
        flushSync(() => {
          cancel();
          // Offline queries can remain paused on the last successful snapshot without ever entering isFetching.
          setReconciling(!!reconcile);
          setCreated(success ?? '');
        });
        (success || reconcile ? heading : opener).current?.focus();
        if (reconcile) {
          void refresh()
            .catch(() => { /* The query error keeps the opener disabled. */ })
            .finally(() => setReconciling(false));
        }
      }} />}
    {editing === 'new' && <EpisodeEditor film={false} pending={mutation.isPending} save={save} cancel={cancel} />}
    {mutation.isError && <CatalogSaveError error={mutation.error} />}
    <ol className="grid min-w-0 grid-cols-1 gap-3">
      {items.map((item, index) => {
        const label = strings.admin.uploadEpisode(item);
        const videoStatus = item.videoStatus === null ? null
          : VIDEO_ASSET_STATUSES.find(candidate => candidate === item.videoStatus) ?? UNKNOWN_ENUM_VALUE;
        return <li className="admin-block grid grid-cols-1 gap-3" key={item.id}>
          <div className="flex flex-wrap items-center gap-3">
            <div className="mr-auto grid min-w-0 gap-1">
              <span className="text-sm font-medium text-pink-300">{t.episode(item.ordinal)}
                {item.displayLabel && item.displayLabel !== String(item.ordinal)
                  && ' · ' + strings.admin.episodeLabel + ' ' + item.displayLabel}
              </span>
              <strong className="text-lg">{item.name || t.unnamed}</strong>
            </div>
            <StatusBadge>{strings.catalogStatuses[item.status]}</StatusBadge>
            <StatusBadge>
              {videoStatus === null ? strings.admin.noVideo : strings.videoStatuses[videoStatus]}
            </StatusBadge>
          </div>
          {!!item.sourceStreams?.length && <details>
            <summary className="cursor-pointer">{strings.admin.streams.summary}</summary>
            <ul className="grid gap-1 py-2 [overflow-wrap:anywhere]">
              {item.sourceStreams.map(stream => {
                const text = strings.admin.streams;
                const fields = [text.types[stream.type], stream.codec, stream.language].filter(Boolean);
                const reason = stream.reason && text.reasons[stream.reason];
                const outcome = [text.outcomes[stream.outcome], reason].filter(Boolean).join(' · ');
                return <li key={stream.index}>
                  #{stream.index} {fields.join(' · ')}
                  {' — '}{outcome}
                </li>;
              })}
            </ul>
          </details>}
          {editing === item.id ?
            <EpisodeEditor film={film} current={item} pending={mutation.isPending} save={save} cancel={cancel} /> :
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={!!editing || mutation.isPending}
                onClick={() => setEditing(item.id)}>{strings.admin.edit}</Button>
              {item.currentReadyAssetId && <>
                <Button id={`vietsub-preview-${item.id}`} disabled={!!editing || mutation.isPending}
                  aria-label={t.preview + ' · ' + label} onClick={() => show(item.id, 'preview')}>{t.preview}</Button>
                <Button id={`vietsub-review-${item.id}`} variant="secondary" disabled={!!editing || mutation.isPending}
                  aria-label={t.check + ' · ' + label} onClick={() => show(item.id, 'review')}>{t.check}</Button>
              </>}
              <LinkButton variant={item.currentReadyAssetId ? 'ghost' : 'primary'} state={origin}
                to={`/admin/titles/${titleId}/episodes/${item.id}/video`}
                aria-label={[strings.admin.upload, parentTitle, strings.admin.uploadEpisode(item), parentDetails].join(' · ')}>
                {strings.admin.upload}
              </LinkButton>
              <LinkButton variant="ghost" state={origin} to={queueLink(titleId, item.id)}
                aria-label={[queue.heading, parentTitle, label].join(' · ')}>{queue.heading}</LinkButton>
              {!film && <ArchiveButton text={strings.admin.archiveEpisode}
                archived={item.status === 'ARCHIVED'} disabled={!!editing || mutation.isPending} successFocus={heading}
                archive={() => mutation.mutateAsync(() => writeCatalog(apiClient, 'DELETE', episodePath(item.id)))} />}
              {!film && <OrderControls index={index} count={items.length} label={label}
                save="immediate" disabled={!!editing || mutation.isPending}
                onMove={offset => mutation.mutate(() => moveInCurrentOrder(
                  async () => (await loadAll<AdminEpisode>(apiClient, path)).items.map(episode => episode.id),
                  item.id, index, offset, ids => writeCatalog(apiClient, 'PUT', `${path}/order`, { ids })))} />}
            </div>}
        </li>;
      })}
    </ol>
  </section>;
}

function EpisodeEditor({ current, film, pending, save, cancel }: {
  current?: AdminEpisode;
  film: boolean;
  pending: boolean;
  save: (form: FormData) => Promise<void>;
  cancel: () => void;
}) {
  const [dirty, setDirty] = useState(false);
  return <form onChange={() => setDirty(true)} onSubmit={event => submitForm(event, save)}>
    <DraftGuard dirty={dirty} pending={pending} />
    <fieldset className="grid gap-4 rounded-panel border border-line p-4" disabled={pending}>
      <legend>{current ? strings.admin.editEpisode : strings.admin.newEpisode}</legend>
      <Field id="episode-label" label={strings.admin.episodeLabel}>{props => <TextInput {...props} name="displayLabel"
        maxLength={50} defaultValue={current?.displayLabel ?? ''} />}</Field>
      <Field id="episode-name" label={strings.admin.name}>{props => <TextInput {...props} name="name"
        maxLength={255} defaultValue={current?.name ?? ''} />}</Field>
      <Field id="episode-synopsis" label={strings.admin.synopsis}>{props => <TextArea {...props} name="synopsis"
        maxLength={5000} defaultValue={current?.synopsis ?? ''} />}</Field>
      {film
        ? <input name="status" type="hidden" value="PUBLISHED" />
        : <StatusField value={current?.status ?? 'DRAFT'} />}
      <FormActions pending={pending} cancel={cancel} />
    </fieldset>
  </form>;
}

function StatusField({ value }: { value: MovieStatus }) {
  return <Field id="catalog-status" label={strings.admin.status}>
    {props => <Select {...props} defaultValue={value} name="status">
      {Object.entries(strings.catalogStatuses).map(([status, title]) =>
        <option key={status} value={status}>{title}</option>)}
    </Select>}
  </Field>;
}

function FormActions({ pending, cancel }: { pending: boolean; cancel: () => void }) {
  return <div className="flex flex-wrap gap-2">
    <Button loading={pending} type="submit">{strings.admin.save}</Button>
    <Button variant="secondary" onClick={cancel}>{strings.common.cancel}</Button>
  </div>;
}

function ArchiveButton({ text, disabled, archived, archive, successFocus }: {
  text: string;
  disabled: boolean;
  archived: boolean;
  archive: () => Promise<unknown>;
  successFocus: RefObject<HTMLHeadingElement>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const succeeded = useRef(false);
  const close = () => {
    if (!pending) setOpen(false);
  };
  const confirm = async () => {
    setError(null);
    dialog.current?.focus();
    setPending(true);
    try {
      await archive();
      succeeded.current = true;
      setOpen(false);
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  };
  return <>
    {!archived && <Button ref={trigger} variant="danger" disabled={disabled} onClick={() => {
      succeeded.current = false;
      setError(null);
      setOpen(true);
    }}>{strings.admin.archive}</Button>}
    {open && <Dialog labelledBy="catalog-archive-title" describedBy="catalog-archive-description" dialogRef={dialog}
      initialFocusRef={cancel} onEscape={close}
      returnFocus={() => (succeeded.current ? successFocus.current : trigger.current ?? successFocus.current)?.focus()}>
      <h2 id="catalog-archive-title" className="text-xl font-semibold">{strings.admin.archive}</h2>
      <p id="catalog-archive-description" className="my-4">{text}</p>
      {error !== null && <ErrorState error={error} title={strings.admin.saveError} />}
      <div className="flex gap-2">
        <Button ref={cancel} variant="secondary" disabled={pending} onClick={close}>{strings.common.cancel}</Button>
        <Button variant="danger" loading={pending} onClick={() => void confirm()}>{strings.admin.archive}</Button>
      </div>
    </Dialog>}
  </>;
}

function DraftGuard({ dirty, pending }: { dirty: boolean; pending: boolean }) {
  const allowed = useRef(false);
  const router = useContext(UNSAFE_DataRouterContext);
  return router ? <UnsavedMovieChanges allowNavigation={allowed} dirty={dirty} pending={pending}
    routeKey={location => location.pathname + location.search} /> : null;
}

/**
 * Moves one item within the order the server holds now, read just before the write, and writes the result only when
 * the item can still move. A stale page therefore never restores an order another admin has replaced since.
 */
async function moveInCurrentOrder(currentIds: () => Promise<string[]>, id: string, index: number, offset: number,
                                  write: (ids: string[]) => Promise<unknown>) {
  const current = await currentIds();
  // Do not apply a relative move twice if another administrator has already moved the selected row.
  if (current[index] !== id) throw new StalePosition();
  const ids = movedOrder(current, id, offset);
  if (!ids) throw new StalePosition();
  await write(ids);
}

function submitForm(event: FormEvent<HTMLFormElement>, save: (form: FormData) => Promise<void>) {
  event.preventDefault();
  void save(new FormData(event.currentTarget));
}

function franchiseInput(form: FormData): FranchiseInput {
  return { name: String(form.get('name')).trim(), slug: String(form.get('slug')),
    description: optionalText(form, 'description'), status: form.get('status') as MovieStatus };
}

function episodeInput(form: FormData): EpisodeInput {
  return { displayLabel: optionalText(form, 'displayLabel'), name: optionalText(form, 'name'),
    synopsis: optionalText(form, 'synopsis'), status: form.get('status') as MovieStatus };
}

function optionalText(form: FormData, key: string) {
  return String(form.get(key) ?? '').trim() || null;
}
