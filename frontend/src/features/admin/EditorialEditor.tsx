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
import { writeCollection, writeHome, type Collection, type Home, type Transition } from './editorialApi';
import { EditorialOrder } from './EditorialOrder';
import { editorial as t } from './editorialStrings';

type Request = { reload(): void; reloading: boolean };

export function EditorialEditor({ initial, ...request }: Request & { initial: Collection | Home | null }) {
  return initial && 'pinIds' in initial
    ? <HomeEditor {...request} initial={initial} />
    : <CollectionEditor {...request} initial={initial} />;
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
    },
    onSettled: () => {
      inFlight.current = false;
    }
  });
  function submit(action: Transition | undefined, onSuccess: (result: T) => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    mutation.mutate(action, { onSuccess });
  }
  return { submit, error: mutation.error, isPending: mutation.isPending, isSuccess: mutation.isSuccess };
}

function status(error: unknown) {
  return error instanceof ApiRequestError ? error.status : 0;
}

function Feedback({ error, saved, reload, reloading, create }: Request & {
  error: unknown; saved: boolean; create?: boolean;
}) {
  return <>
    <p className="text-success" role="status">{saved ? t.saved : ''}</p>
    {status(error) === 409 ? <div className="grid justify-items-start gap-3" role="alert">
      <p className="text-warning">{t.conflict}</p>
      <Button loading={reloading} onClick={reload} variant="secondary">{t.reload}</Button>
    </div> : error ? <ErrorState error={error}
      title={create && uncertain(error) ? t.unknown : strings.admin.saveError} /> : null}
  </>;
}

function uncertain(error: unknown) {
  return !!error && (!status(error) || status(error) >= 500);
}

function changed(current: string[], saved: string[]) {
  return current.length !== saved.length || current.some((id, index) => id !== saved[index]);
}

function HomeEditor({ initial, ...request }: Request & { initial: Home }) {
  const apiClient = useApiClient();
  const [home, setHome] = useState(initial);
  const [pinIds, setPins] = useState(initial.pinIds);
  const [heroTitleIds, setHero] = useState(initial.heroTitleIds);
  const [optOut, setOptOut] = useState(false);
  const allowNavigation = useRef(false);
  const pinsChanged = changed(pinIds, home.pinIds) || optOut;
  const heroChanged = changed(heroTitleIds, home.heroTitleIds);
  const dirty = pinsChanged || heroChanged;
  // An omitted pin order preserves the first-publication default. An explicit [] consumes it.
  const save = useSave(() => writeHome(apiClient, home, {
    ...(pinsChanged ? { pinIds } : {}),
    ...(heroChanged ? { heroTitleIds } : {})
  }));
  if (status(save.error) === 403) return <ForbiddenPage />;
  return <>
    <div className="grid gap-2">
      <h1 className="text-section font-semibold sm:text-3xl">{t.home}</h1>
      <p className="text-metadata text-text-muted">{t.homeHelp}</p>
    </div>
    <UnsavedMovieChanges dirty={dirty} pending={save.isPending} allowNavigation={allowNavigation} />
    <fieldset className="grid min-w-0 gap-4" disabled={save.isPending || status(save.error) === 409}>
      <EditorialOrder kind="hero" ids={heroTitleIds} change={setHero} />
      <EditorialOrder kind="pins" ids={pinIds} change={setPins} />
      {!home.defaultConsumed && !pinIds.length && <label className="flex items-center gap-2">
        <input type="checkbox" checked={optOut} onChange={event => setOptOut(event.target.checked)} />
        {t.noDefault}
      </label>}
      <Button className="justify-self-start" disabled={!dirty} loading={save.isPending}
        onClick={() => save.submit(undefined, result => {
          setHome(result);
          setHero(result.heroTitleIds);
          setPins(result.pinIds);
          setOptOut(false);
        })}>{t.saveHome}</Button>
    </fieldset>
    <Feedback {...request} saved={save.isSuccess && !dirty} error={save.error} />
  </>;
}

function CollectionEditor({ initial, ...request }: Request & { initial: Collection | null }) {
  const apiClient = useApiClient();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const allowNavigation = useRef(false);
  const [item, setItem] = useState(initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [titleIds, setIds] = useState(initial?.titleIds ?? []);
  const [confirm, setConfirm] = useState(false);
  const archived = item?.status === 'ARCHIVED';
  const published = item?.status === 'PUBLISHED';
  const trimmed = trimCatalogText(name);
  const badName = !trimmed || [...trimmed].length > 100 || /[\p{Cc}\p{Cs}]/u.test(name);
  const badDescription = [...description].length > 500 || /[\p{Cc}\p{Cs}]/u.test(description.replace(/[\r\n\t]/g, ''));
  const dirty = name !== (item?.name ?? '') || description !== (item?.description ?? '')
    || changed(titleIds, item?.titleIds ?? []);
  const save = useSave(action => writeCollection(apiClient, item, { name: trimmed, description, titleIds }, action));
  const blocked = save.isPending || status(save.error) === 409 || (!item && uncertain(save.error));
  const invalid = badName || badDescription || (published && !titleIds.length);
  const submit = (action?: Transition) => {
    if (blocked || (action ? dirty : invalid || !dirty || archived)) return;
    save.submit(action, result => {
      if (!item) {
        allowNavigation.current = true;
        navigate({ pathname: `/admin/collections/${result.id}`, search: search.toString() }, { replace: true });
        return;
      }
      setItem(result);
      setName(result.name);
      setDescription(result.description);
      setIds(result.titleIds);
    });
  };
  if (status(save.error) === 403) return <ForbiddenPage />;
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
    <UnsavedMovieChanges dirty={dirty} pending={save.isPending} allowNavigation={allowNavigation} />
    <form onSubmit={event => {
      event.preventDefault();
      submit();
    }}>
      <fieldset className="grid min-w-0 gap-4" disabled={blocked}>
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
    <Feedback {...request} saved={save.isSuccess && !dirty} error={save.error} create={!item} />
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
