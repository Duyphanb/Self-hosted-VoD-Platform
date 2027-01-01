import { useDraftSync } from './DraftSync';
import { revisionText as r } from '../../strings/revision';
import { Compare, Discard, RevisionReview, type Review } from './RevisionReview';
import { useSessionDraft } from './drafts';
import { OrderDiff } from './OrderDiff';
import { conflict, uncertain } from './revisions';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { Field, TextArea, TextInput } from '../../components/Primitives';
import { ErrorState } from '../../components/StateViews';
import { ApiRequestError } from '../../lib/api/client';
import { ForbiddenPage } from '../../pages/AccessPages';
import { vietnameseStrings as strings } from '../../strings/vi';
import { useApiClient } from '../auth/AuthContext';
import { MovieStatusBadge } from '../movies/components/MovieStatusBadges';
import { UnsavedMovieChanges } from '../movies/components/UnsavedMovieChanges';
import { trimCatalogText } from '../movies/movieFormModel';
import { listCollections, openEditor, writeCollection, writeHome, type Collection, type Home, type Transition } from './editorialApi';
import { EditorialOrder } from './EditorialOrder';
import { editorial as t } from './editorialStrings';

export function EditorialEditor({ initial }: { initial: Collection | Home | null }) {
  return initial && 'pinIds' in initial ? <HomeEditor initial={initial} /> : <CollectionEditor initial={initial} />;
}

function order(ids: string[], orderVersion: string) {
  return { orderVersion, items: ids.map(id => ({ id, label: '' })) };
}

function useSave<T>(write: (action: Transition | undefined) => Promise<T>) {
  const cache = useQueryClient();
  const inFlight = useRef(false);
  const mutation = useMutation({
    mutationFn: write,
    retry: false,
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['editorial'] });
      void cache.invalidateQueries({ queryKey: ['admin-editorial', 'list'] });
      void cache.invalidateQueries({ queryKey: ['admin-editorial', 'choices'] });
    }
  });
  async function submit(action: Transition | undefined, onSuccess: (result: T) => void,
    sync: { prepare(): Promise<boolean>; remove(official: boolean): Promise<boolean>;
      resume(): void }) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      if (!await sync.prepare()) return;
      const result = await mutation.mutateAsync(action);
      if (await sync.remove(true)) onSuccess(result);
    } catch {
      // Feedback and recovery use the exact mutation failure.
    } finally {
      sync.resume();
      inFlight.current = false;
    }
  }
  return {
    submit, reset: mutation.reset, error: mutation.error, data: mutation.data,
    isPending: mutation.isPending, isSuccess: mutation.isSuccess
  };
}

function status(error: unknown) {
  return error instanceof ApiRequestError ? error.status : 0;
}

function reviewFor(error: unknown): Review | undefined {
  if (!error) return undefined;
  if (conflict(error)) return 'conflict';
  return uncertain(error) ? 'unknown' : undefined;
}

function Feedback({ error, saved, unchanged }: { error: unknown; saved: boolean; unchanged: boolean }) {
  return <>
    <p className="text-success" role="status">{saved ? unchanged ? r.unchanged : t.saved : ''}</p>
    {error && !reviewFor(error) ? <ErrorState error={error} title={strings.admin.saveError} /> : null}
  </>;
}

function changed(current: string[], saved: string[]) {
  return current.length !== saved.length || current.some((id, index) => id !== saved[index]);
}

function HomeEditor({ initial }: { initial: Home }) {
  const apiClient = useApiClient();
  const session = useSessionDraft<{
    home: Home; pinIds: string[]; heroTitleIds: string[]; optOut: boolean; review?: Review;
  }>('editorial/home', () => ({ home: initial, pinIds: initial.pinIds, heroTitleIds: initial.heroTitleIds, optOut: false }));
  const [home, setHome] = useState(session.draft.home);
  const [pinIds, setPins] = useState(session.draft.pinIds);
  const [heroTitleIds, setHero] = useState(session.draft.heroTitleIds);
  const [optOut, setOptOut] = useState(session.draft.optOut);
  const [old, setOld] = useState<string[]>();
  const [unchanged, setUnchanged] = useState(false);
  const allowNavigation = useRef(false);
  const pinsChanged = changed(pinIds, home.pinIds) || optOut;
  const heroChanged = changed(heroTitleIds, home.heroTitleIds);
  const dirty = pinsChanged || heroChanged;
  // An omitted pin order preserves the first-publication default. An explicit [] consumes it.
  const save = useSave(() => writeHome(apiClient, home, {
    ...(pinsChanged ? { pinIds } : {}),
    ...(heroChanged ? { heroTitleIds } : {})
  }));
  const review = reviewFor(save.error) ?? session.draft.review;
  const reset = (latest: Home) => {
    session.discard();
    session.setDraft({ home: latest, pinIds: latest.pinIds, heroTitleIds: latest.heroTitleIds, optOut: false });
    setHome(latest);
    setHero(latest.heroTitleIds);
    setPins(latest.pinIds);
    setOptOut(false);
  };
  const sync = useDraftSync({
    slot: 'editorial/home', value: { home, pinIds, heroTitleIds, optOut, review, old }, dirty: dirty || !!review,
    reset: () => reset(initial),
    checkRestore: async (saved, signal) => {
      if (saved.review) return saved;
      const latest = await openEditor(apiClient, 'home', signal) as Home;
      return saved.home.revision === latest.revision ? saved : { ...saved, review: 'conflict' as const };
    },
    restore: saved => {
      setHome(saved.home);
      setPins(saved.pinIds);
      setHero(saved.heroTitleIds);
      setOptOut(saved.optOut);
      setOld(saved.old);
      session.setDraft(saved);
    }
  });
  if (status(save.error) === 403) return <ForbiddenPage />;
  if (sync.hidden) return <>{sync.panel}</>;
  return <>
    <div className="grid gap-2">
      <h1 className="text-section font-semibold sm:text-3xl">{t.home}</h1>
      <p className="text-metadata text-text-muted">{t.homeHelp}</p>
    </div>
    {sync.panel}
    <UnsavedMovieChanges dirty={dirty || !!review} pending={save.isPending} allowNavigation={allowNavigation}
      onKeep={() => session.keep({ home, pinIds, heroTitleIds, optOut, review })} onDiscard={() => sync.remove()} />
    {session.restored && <p>{r.restored}</p>}
    {old && <p className="[overflow-wrap:anywhere]">{r.oldOrder} · {old.join(' · ')}</p>}
    {review && <RevisionReview mode={review} read={async () =>
      await openEditor(apiClient, 'home', new AbortController().signal) as Home}>
      {(latest, confirmed) => <>
        <h3>{t.hero}</h3>
        <OrderDiff base={order(home.heroTitleIds, home.revision)} mine={heroTitleIds}
          latest={order(latest.heroTitleIds, latest.revision)} />
        <h3>{t.pins}</h3>
        <OrderDiff base={order(home.pinIds, home.revision)} mine={pinIds}
          latest={order(latest.pinIds, latest.revision)} />
        {optOut && <p>{r.mine} · {t.noDefault}</p>}
        <p>{r.manualOrder}</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!confirmed} onClick={() => {
            setOld([...heroTitleIds, ...pinIds]);
            reset(latest);
            save.reset();
          }}>{r.resetOrder}</Button>
          <Discard onDiscard={async () => {
            if (!await sync.remove()) return;
            reset(latest);
            save.reset();
          }} />
        </div>
      </>}
    </RevisionReview>}
    <fieldset className="grid min-w-0 gap-4" disabled={sync.locked || save.isPending || !!review}>
      <EditorialOrder kind="hero" ids={heroTitleIds} change={setHero} />
      <EditorialOrder kind="pins" ids={pinIds} change={setPins} />
      {!home.defaultConsumed && !pinIds.length && <label className="flex items-center gap-2">
        <input type="checkbox" checked={optOut} onChange={event => setOptOut(event.target.checked)} />
        {t.noDefault}
      </label>}
      <Button className="justify-self-start" disabled={!dirty} loading={save.isPending}
        onClick={() => save.submit(undefined, result => {
          setUnchanged(home.revision === result.revision);
          reset(result);
          setOld(undefined);
        }, sync)}>{t.saveHome}</Button>
    </fieldset>
    <Feedback saved={save.isSuccess && !dirty} error={save.error} unchanged={unchanged} />
  </>;
}

function CollectionEditor({ initial }: { initial: Collection | null }) {
  const apiClient = useApiClient();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const allowNavigation = useRef(false);
  const session = useSessionDraft<{
    item: Collection | null; name: string; description: string; titleIds: string[]; review?: Review;
  }>('editorial/' + (initial?.id ?? 'new'), () => ({
    item: initial, name: initial?.name ?? '', description: initial?.description ?? '', titleIds: initial?.titleIds ?? []
  }));
  const [item, setItem] = useState(session.draft.item);
  const [name, setName] = useState(session.draft.name);
  const [description, setDescription] = useState(session.draft.description);
  const [titleIds, setIds] = useState(session.draft.titleIds);
  const [old, setOld] = useState<string[]>();
  const [unchanged, setUnchanged] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const archived = item?.status === 'ARCHIVED';
  const published = item?.status === 'PUBLISHED';
  const trimmed = trimCatalogText(name);
  const badName = !trimmed || [...trimmed].length > 100 || /[\p{Cc}\p{Cs}]/u.test(name);
  const badDescription = [...description].length > 500 || /[\p{Cc}\p{Cs}]/u.test(description.replace(/[\r\n\t]/g, ''));
  const dirty = name !== (item?.name ?? '') || description !== (item?.description ?? '')
    || changed(titleIds, item?.titleIds ?? []);
  const save = useSave(action =>
    writeCollection(apiClient, item, { name: trimmed, description, titleIds }, action));
  const review = reviewFor(save.error) ?? session.draft.review;
  const blocked = save.isPending || !!review;
  const read = async () => {
    const signal = new AbortController().signal;
    const matches: string[] = [];
    const latest = item ? await openEditor(apiClient, item.id, signal) as Collection : null;
    if (!item) {
      for (let page = 0; ; page += 1) {
        const data = await listCollections(apiClient, page, null, signal);
        matches.push(...data.items.filter(row => row.name === trimmed)
          .map(row => [row.name, row.id, row.revision].join(' · ')));
        if ((page + 1) * data.size >= data.totalElements) break;
      }
    }
    return { latest, matches };
  };
  const apply = (latest: Collection | null, draft?: { name: string; description: string }) => {
    const next = { name: draft?.name ?? latest?.name ?? '', description: draft?.description ?? latest?.description ?? '',
      titleIds: latest?.titleIds ?? [], item: latest };
    if (draft) setOld(titleIds);
    else setOld(undefined);
    setItem(latest);
    setName(next.name);
    setDescription(next.description);
    setIds(next.titleIds);
    session.discard();
    session.setDraft(next);
    save.reset();
  };
  const sync = useDraftSync({
    slot: 'editorial/' + (initial?.id ?? 'new'),
    value: { item, name, description, titleIds, review, old }, dirty: dirty || !!review,
    reset: () => apply(initial),
    checkRestore: async (saved, signal) => {
      if (saved.review || !initial) return saved;
      const latest = await openEditor(apiClient, initial.id, signal) as Collection;
      return saved.item?.revision === latest.revision && saved.item?.homeRevision === latest.homeRevision
        ? saved : { ...saved, review: 'conflict' as const };
    },
    restore: saved => {
      setItem(saved.item);
      setName(saved.name);
      setDescription(saved.description);
      setIds(saved.titleIds);
      setOld(saved.old);
      session.setDraft(saved);
    }
  });
  if (status(save.error) === 403) return <ForbiddenPage />;
  if (sync.hidden) return <>
    {sync.panel}
    {save.data && !item && <p className="[overflow-wrap:anywhere]">
      {r.createdCollection} · {save.data.name} · {save.data.id}
    </p>}
  </>;
  const invalid = badName || badDescription || (published && !titleIds.length);
  const submit = (action?: Transition) => {
    if (blocked || (action ? dirty : invalid || !dirty || archived)) return;
    save.submit(action, result => {
      session.discard();
      setUnchanged(item?.revision === result.revision);
      setOld(undefined);
      if (!item) {
        allowNavigation.current = true;
        navigate({ pathname: `/admin/collections/${result.id}`, search: search.toString() }, { replace: true });
        return;
      }
      setItem(result);
      setName(result.name);
      setDescription(result.description);
      setIds(result.titleIds);
    }, sync);
  };
  let actions: ReactNode;
  if (archived) {
    actions = <Button onClick={() => submit('restore')}>{t.restore}</Button>;
  } else if (item) {
    actions = <>
      {published ? <Button disabled={dirty} variant="secondary" onClick={() => submit('unpublish')}>
        {t.unpublish}
      </Button> : <Button disabled={dirty || !titleIds.length} variant="secondary"
        onClick={() => submit('publish')}>{t.publish}</Button>}
      <Button variant="danger" disabled={dirty} onClick={() => setConfirm(true)}>{strings.admin.archive}</Button>
    </>;
  }

  return <>
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 text-section font-semibold [overflow-wrap:anywhere] sm:text-3xl">
          {item?.name ?? t.new}
        </h1>
        {item && <MovieStatusBadge status={item.status} />}
      </div>
      <p className="text-metadata text-text-muted">{archived ? t.archived : published ? t.published : t.draftHelp}</p>
    </div>
    {sync.panel}
    <UnsavedMovieChanges dirty={dirty || !!review} pending={save.isPending} allowNavigation={allowNavigation}
      onKeep={() => session.keep({ item, name, description, titleIds, review })} onDiscard={() => sync.remove()} />
    {session.restored && <p>{r.restored}</p>}
    {old && <p className="[overflow-wrap:anywhere]">{r.oldOrder} · {old.join(' · ')}</p>}
    {review && <RevisionReview mode={review} read={read}>
      {({ latest, matches }, confirmed) => <>
        {!item && <>
          <p>{r.checkList}</p>
          <ul>{matches.map(match => <li key={match}>{match}</li>)}</ul>
        </>}
        {item && latest && <p>{r.base} · {r.version(item.revision)} → {r.latest} · {r.version(latest.revision)}</p>}
        {item && latest && item.status !== latest.status && <div className="flex flex-wrap items-center gap-2">
          <MovieStatusBadge status={item.status} /> → <MovieStatusBadge status={latest.status} />
        </div>}
        {item && latest && item.homeRevision !== latest.homeRevision &&
          <p>{r.homeRevision} · {item.homeRevision} → {latest.homeRevision}</p>}
        {(item?.titleIds.length || titleIds.length || latest?.titleIds.length) ? <>
          <OrderDiff base={order(item?.titleIds ?? [], item?.revision ?? '')} mine={titleIds}
            latest={order(latest?.titleIds ?? [], latest?.revision ?? '')} />
          <p>{r.manualOrder}</p>
        </> : null}
        <Compare confirmed={confirmed} base={{ name: item?.name ?? '', description: item?.description ?? '' }}
          mine={{ name, description }} latest={{ name: latest?.name ?? '', description: latest?.description ?? '' }}
          fields={[{ label: t.name, keys: ['name'] }, { label: strings.admin.description, keys: ['description'] }]}
          discard={async () => { if (await sync.remove()) apply(latest); }} apply={draft => apply(latest, draft)} />
      </>}
    </RevisionReview>}
    <form onSubmit={event => {
      event.preventDefault();
      submit();
    }}>
      <fieldset className="grid min-w-0 gap-4" disabled={sync.locked || blocked}>
        <Field id="name" label={t.name} help={t.nameHelp} error={badName && (name || item) ? t.invalidName : undefined}>
          {attrs => <TextInput {...attrs} readOnly={archived} required value={name}
            onChange={event => setName(event.target.value)} />}
        </Field>
        <Field id="description" label={strings.admin.description} help={t.descriptionHelp}
          error={badDescription ? t.invalidDescription : undefined}>
          {attrs => <TextArea {...attrs} readOnly={archived} value={description} rows={3}
            onChange={event => setDescription(event.target.value)} />}
        </Field>
        <EditorialOrder kind="members" ids={titleIds} change={setIds} readOnly={archived} />
        {!archived && !titleIds.length && <p className="text-warning">{t.needTitles}</p>}
        {!archived && !published && <p className="text-metadata text-text-muted">{t.firstPin}</p>}
        {item && dirty && <p className="text-metadata">{t.saveFirst}</p>}
        <div className="flex flex-wrap gap-3">
          {!archived && <Button type="submit" disabled={!dirty || invalid} loading={save.isPending}>
            {published ? strings.admin.save : t.saveDraft}
          </Button>}
          {actions}
        </div>
      </fieldset>
    </form>
    <Feedback saved={save.isSuccess && !dirty} error={save.error} unchanged={unchanged} />
    {confirm && <ConfirmArchive name={name} cancel={() => setConfirm(false)} archive={() => {
      setConfirm(false);
      submit('archive');
    }} />}
  </>;
}

function ConfirmArchive({ name, cancel, archive }: { name: string; cancel(): void; archive(): void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const initial = useRef<HTMLButtonElement>(null);
  return <Dialog dialogRef={dialog} initialFocusRef={initial} onEscape={cancel}
    labelledBy="archive-heading" describedBy="archive-help">
    <h2 className="text-lg font-semibold [overflow-wrap:anywhere]" id="archive-heading">{t.archive(name)}</h2>
    <p className="my-4 text-text-muted" id="archive-help">{t.archiveHelp}</p>
    <div className="flex flex-wrap gap-3">
      <Button ref={initial} variant="secondary" onClick={cancel}>{strings.common.cancel}</Button>
      <Button variant="danger" onClick={archive}>{strings.admin.archive}</Button>
    </div>
  </Dialog>;
}
