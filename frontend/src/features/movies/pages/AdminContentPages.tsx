import { DraftContext } from '../../admin/drafts';
import { useOrder } from '../../admin/OrderReview';
import { RevisionReview, type Review } from '../../admin/RevisionReview';
import { conflict, revision, uncertain } from '../../admin/revisions';
import { revisionText as r } from '../../../strings/revision';
import { CatalogEditor } from '../components/CatalogEditor';
import { workspace as t } from '../../../strings/adminWorkspace';
import { studio } from '../../../strings/encodingStudio';
import { queue } from '../../../strings/encoding';
import { queueLink } from '../encodingQueue';
import { OrderControls } from '../../../components/OrderControls';
import { AdminPoster } from '../components/AdminPoster';
import { AdminTitleHeader } from '../components/AdminTitleHeader';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { lazy, Suspense, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { StatusBadge } from '../../../components/Primitives';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import { NotFoundPage } from '../../../pages/NotFoundPage';
import { useApiClient } from '../../auth/AuthContext';
import {
  episodeKey, episodePath, episodesPath, franchiseKey, franchisesPath, getFranchise, listFranchises, loadAll,
  writeCatalog, type AdminEpisode, type FranchisePart
} from '../catalogAdminApi';
import { BulkEpisodes } from '../components/BulkEpisodes';
import { useAdminMovieDetail } from '../adminMovieQueries';
import { getMovie, movieKeys, UNKNOWN_ENUM_VALUE, VIDEO_ASSET_STATUSES } from '../moviesApi';


const ReleaseStudio = lazy(() => import('../release/ReleaseStudio'));
const VietsubPanel = lazy(() => import('../vietsub/VietsubPanel'));

function useCatalogMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: franchiseKey }),
      queryClient.invalidateQueries({ queryKey: episodeKey }),
      queryClient.invalidateQueries({ queryKey: movieKeys.all })
    ])
  });
}

export function AdminFranchisesPage() {
  const apiClient = useApiClient();
  const [creating, setCreating] = useState(!!useContext(DraftContext)?.has('franchise/new'));
  const query = useQuery({
    queryKey: franchiseKey,
    queryFn: ({ signal }) => listFranchises(apiClient, signal)
  });
  const mutation = useCatalogMutation();
  return <section className="grid gap-4">
    <h1 className="text-page font-semibold">{strings.admin.franchises}</h1>
    {!creating && <div><Button onClick={() => setCreating(true)}>{strings.admin.newFranchise}</Button></div>}
    {creating && <CatalogEditor mutate={mutation.mutateAsync}
      cancel={() => {
        mutation.reset();
        setCreating(false);
      }} />}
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
  const [editing, setEditing] = useState(!!useContext(DraftContext)?.has('franchise/' + id));
  const path = `${franchisesPath}/${id}`;
  const query = useQuery({
    queryKey: [...franchiseKey, id],
    queryFn: ({ signal }) => getFranchise(apiClient, id, signal)
  });
  const mutation = useCatalogMutation();
  const order = useOrder(path, async signal => partOrder(await getFranchise(apiClient, id, signal)),
    (ids, expectedVersion) =>
      mutation.mutateAsync(() => writeCatalog(apiClient, 'PUT', path + '/titles/order', { ids, expectedVersion })));
  if (query.isPending) return <LoadingState label={strings.admin.loading} />;
  if (!query.data) {
    return <ErrorState error={query.error} title={strings.admin.loadError} onRetry={() => void query.refetch()} />;
  }
  const { franchise, items } = query.data;
  return <section className="grid gap-4">
    <div><LinkButton variant="secondary" to={franchisesPath}>{strings.admin.franchises}</LinkButton></div>
    <h1 className="text-page font-semibold" ref={heading} tabIndex={-1}>{franchise.name}</h1>
    {editing ? <CatalogEditor current={franchise} mutate={mutation.mutateAsync}
      cancel={() => {
        mutation.reset();
        setEditing(false);
      }} /> : <div className="flex flex-wrap items-center gap-3">
      <StatusBadge>{strings.catalogStatuses[franchise.status]}</StatusBadge>
      <Button variant="secondary" disabled={mutation.isPending || order.locked} onClick={() => setEditing(true)}>
        {strings.admin.edit}
      </Button>
      <ArchiveButton text={strings.admin.archiveFranchise} disabled={mutation.isPending || order.locked}
        archived={franchise.status === 'ARCHIVED'} successFocus={heading}
        version={franchise.version} label={franchise.name}
        read={async () => (await query.refetch({ throwOnError: true })).data!.franchise}
        archive={version => mutation.mutateAsync(() => writeCatalog(apiClient, 'DELETE',
          path + '?expectedVersion=' + revision(version)))} />
    </div>}
    {franchise.description && !editing && <p className="whitespace-pre-line">{franchise.description}</p>}
    {query.isError && <ErrorState error={query.error} title={strings.admin.loadError}
      onRetry={() => void query.refetch()} />}
    {!editing && order.panel}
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
          save="immediate" disabled={mutation.isPending || editing || order.locked || query.isError}
          onMove={offset => order.move(partOrder(query.data), item.id, offset)} />
      </li>)}
    </ul>
  </section>;
}

function partOrder(page: { items: FranchisePart[]; orderVersion: string }) {
  return { orderVersion: page.orderVersion, items: page.items.map(row => ({
    id: row.id, label: row.franchise ? r.savedPosition(row.franchise.order, row.title) : row.title
  })) };
}

function episodeOrder(page: { items: AdminEpisode[]; orderVersion: string }) {
  return { orderVersion: page.orderVersion, items: page.items.map(row => ({
    id: row.id, label: r.savedPosition(row.ordinal, strings.admin.orderEpisodeLabel(row))
  })) };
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
  const [release, setRelease] = useState(false);
  const [batch, setBatch] = useState(false);
  const requested = params.get('episode');
  const mode = params.get('mode') === 'review' ? 'review' : 'preview';
  const focusAfterClose = useRef<string>();
  const show = (episode: string, next: 'preview' | 'review' | 'versions') => {
    const state = requested ? location.state : { ...location.state, episodeList: titleId };
    setParams({ episode, mode: next }, { replace: !!requested, state });
  };
  const drafts = useContext(DraftContext);
  const [selection, setEditing] = useState<string | null>(() => {
    const prefix = 'episode/' + titleId + '/';
    if (drafts?.has('bulk/' + titleId)) return 'bulk';
    return [...(drafts?.keys() ?? [])].find(key => key.startsWith(prefix))?.slice(prefix.length) ?? null;
  });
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
  const order = useOrder(path, async signal => episodeOrder(await loadAll<AdminEpisode>(apiClient, path, signal)),
    (ids, expectedVersion) => mutation.mutateAsync(() =>
      writeCatalog(apiClient, 'PUT', path + '/order', { ids, expectedVersion })));
  const match = query.data?.items.find(item => item.id === requested && item.titleId === titleId);
  const versions = params.get('mode') === 'versions' ? match : undefined;
  const active = !versions && match?.currentReadyAssetId ? match : undefined;
  // Keep the mounted review on a transient refresh error, but never after losing access.
  const denial = [title.error, query.error].find(error =>
    error instanceof ApiRequestError && [401, 403, 404].includes(error.status));
  useLayoutEffect(() => {
    if (!focusAfterClose.current || batch || release || requested) return;
    (document.getElementById(focusAfterClose.current) ?? heading.current)?.focus();
    focusAfterClose.current = undefined;
  }, [batch, requested, release]);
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
  if (batch || active || versions || release) {
    const close = () => {
      focusAfterClose.current = release ? 'release-studio' : versions ? 'versions-' + versions.id : batch ? 'vietsub-batch' : `vietsub-${mode}-${requested}`;
      // Pop only an entry we pushed from this list. A direct link may have no local history.
      if (release) setRelease(false);
      else if (batch) setBatch(false);
      else if (location.state?.episodeList === titleId) navigate(-1);
      else setParams({}, { replace: true, state: origin });
    };
    return <Suspense fallback={<LoadingState label={strings.admin.loading} />}>
      {(title.isError || query.isError) && <ErrorState error={title.error ?? query.error}
        title={strings.admin.loadError} onRetry={() => void refresh().catch(() => undefined)} />}
      {versions || release ? <ReleaseStudio key={versions?.id ?? 'release'}
        catalog={{ title: title.data, episodes: items, orderVersion: query.data.orderVersion }}
        episode={versions} refresh={refresh} close={close} /> : <VietsubPanel key={active?.id ?? 'batch'} movieStatus={film ? title.data.status : undefined}
        title={parentTitle} titleCode={title.data.slug} releaseYear={title.data.releaseYear}
        episodes={items} refresh={refresh} mode={active ? mode : undefined}
        onModeChange={active ? next => show(active.id, next === 'markers' ? 'versions' : next) : undefined}
        initial={active} close={close} />}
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
    {!editing && <div>
      <Button id="release-studio" disabled={order.locked || !consistent || mutation.isPending}
        onClick={() => setRelease(true)}>Chọn bản và công khai</Button>
    </div>}
    {!editing && items.some(item => item.currentReadyAssetId) && <div>
      <Button disabled={order.locked} id="vietsub-batch" variant="secondary" onClick={() => setBatch(true)}>
        {strings.vietsubAdmin.batch}
      </Button>
    </div>}
    {!editing && order.panel}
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
      {!editing && <Button disabled={order.locked} onClick={() => setEditing('new')}>{strings.admin.newEpisode}</Button>}
      <Button ref={opener} variant="secondary" aria-expanded={editing === 'bulk'}
        aria-controls={editing === 'bulk' ? 'bulk' : undefined}
        disabled={order.locked || !!editing || mutation.isPending || reconciling || query.isError || title.isError
          || query.isFetching || title.isFetching || query.isPaused || title.isPaused} onClick={() => {
          setCreated('');
          setEditing('bulk');
        }}>{strings.bulk.open}</Button>
    </div>}
    {!film && editing === 'bulk' && <BulkEpisodes titleId={titleId} title={title.data.title} items={items}
      orderVersion={query.data.orderVersion} refresh={refresh}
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
    {editing === 'new' && <CatalogEditor titleId={titleId} orderVersion={query.data.orderVersion}
      mutate={mutation.mutateAsync} cancel={cancel} />}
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
            <CatalogEditor titleId={titleId} film={film} current={item}
              mutate={mutation.mutateAsync} cancel={cancel} /> :
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={order.locked || !!editing || mutation.isPending}
                onClick={() => setEditing(item.id)}>{strings.admin.edit}</Button>
              <Button id={'versions-' + item.id} variant="secondary" disabled={order.locked || !!editing || mutation.isPending}
                aria-label={'Phiên bản của tập · ' + label} onClick={() => show(item.id, 'versions')}>
                Phiên bản của tập{item.candidateCount ? ' · ' + item.candidateCount + ' ứng viên' : ''}
              </Button>
              {item.currentReadyAssetId && <>
                <Button id={`vietsub-preview-${item.id}`} disabled={order.locked || !!editing || mutation.isPending}
                  aria-label={t.preview + ' · ' + label} onClick={() => show(item.id, 'preview')}>{t.preview}</Button>
                <Button id={`vietsub-review-${item.id}`} variant="secondary" disabled={order.locked || !!editing || mutation.isPending}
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
                archived={item.status === 'ARCHIVED'} disabled={order.locked || !!editing || mutation.isPending} successFocus={heading}
                version={item.version} label={label}
                read={async () => {
                  const latest = await query.refetch({ throwOnError: true });
                  return latest.data!.items.find(row => row.id === item.id)!;
                }}
                archive={version => mutation.mutateAsync(() => writeCatalog(apiClient, 'DELETE',
                  episodePath(item.id) + '?expectedVersion=' + revision(version)))} />}
              {!film && <OrderControls index={index} count={items.length} label={label}
                save="immediate" disabled={order.locked || !!editing || mutation.isPending}
                onMove={offset => order.move(episodeOrder(query.data!), item.id, offset)} />}
            </div>}
        </li>;
      })}
    </ol>
  </section>;
}

function ArchiveButton({ text, disabled, archived, archive, successFocus, version, label, read }: {
  text: string;
  disabled: boolean;
  archived: boolean;
  archive: (version: string) => Promise<unknown>;
  version: string;
  label: string;
  read: () => Promise<{ name: string | null; status: string; version: string }>;
  successFocus: RefObject<HTMLHeadingElement>;
}) {
  const [open, setOpen] = useState<{ version: string; label: string }>();
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const succeeded = useRef(false);
  const close = () => {
    if (!pending) setOpen(undefined);
  };
  const confirm = async () => {
    if (!open || review || pending) return;
    setError(null);
    dialog.current?.focus();
    setPending(true);
    try {
      await archive(open.version);
      succeeded.current = true;
      setOpen(undefined);
    } catch (failure) {
      if (conflict(failure) || uncertain(failure)) setReview(conflict(failure) ? 'conflict' : 'unknown');
      else setError(failure);
    } finally {
      setPending(false);
    }
  };
  return <>
    {!archived && <Button ref={trigger} variant="danger" disabled={disabled} onClick={() => {
      succeeded.current = false;
      setError(null);
      setReview(undefined);
      setOpen({ version, label });
    }}>{strings.admin.archive}</Button>}
    {open && <Dialog labelledBy="catalog-archive-title" describedBy="catalog-archive-description" dialogRef={dialog}
      initialFocusRef={cancel} onEscape={close}
      returnFocus={() => (succeeded.current ? successFocus.current : trigger.current ?? successFocus.current)?.focus()}>
      <h2 id="catalog-archive-title" className="text-xl font-semibold">{strings.admin.archive}</h2>
      <p id="catalog-archive-description" className="my-4">{text}</p>
      {review && <RevisionReview mode={review} read={read}>
        {latest => <>
          <p>{r.base} · {open.label} · {open.version}</p>
          <p>{r.mine} · {strings.catalog.archivedCurrent}</p>
          <p>{r.latest} · {latest?.name} · {latest?.status} · {latest?.version}</p>
          <p>{r.archiveHelp}</p>
        </>}
      </RevisionReview>}
      {error !== null && <ErrorState error={error} title={strings.admin.saveError} />}
      <div className="flex gap-2">
        <Button ref={cancel} variant="secondary" disabled={pending} onClick={close}>{strings.common.cancel}</Button>
        <Button variant="danger" loading={pending} disabled={!!review} onClick={() => void confirm()}>{strings.admin.archive}</Button>
      </div>
    </Dialog>}
  </>;
}
