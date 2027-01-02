import { useDraftSync } from '../../admin/DraftSync';
import { useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { Field, Select, TextArea, TextInput } from '../../../components/Primitives';
import { ErrorState } from '../../../components/StateViews';
import { slugify } from '../../../lib/slug';
import { workspace } from '../../../strings/adminWorkspace';
import { revisionText as r } from '../../../strings/revision';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { DraftGuard } from '../../admin/DraftGuard';
import { useSessionDraft } from '../../admin/drafts';
import { Compare, RevisionReview, type Review } from '../../admin/RevisionReview';
import { conflict, revision, uncertain } from '../../admin/revisions';
import { useApiClient } from '../../auth/AuthContext';
import { episodePath, episodesPath, franchisesPath, getAdminEpisode, getFranchise, listFranchises,
  loadAll, writeCatalog, type AdminEpisode, type Franchise } from '../catalogAdminApi';
import type { MovieStatus } from '../moviesApi';

type Values = {
  name: string; slug: string; description: string; displayLabel: string; synopsis: string; status: MovieStatus;
};
type Draft = {
  base: Values; values: Values; version?: string; orderVersion?: string; slugEdited: boolean; review?: Review;
};
type Props = {
  titleId?: string; current?: Franchise | AdminEpisode; orderVersion?: string; film?: boolean;
  mutate: (work: () => Promise<unknown>) => Promise<unknown>;
  cancel: () => void;
};

function snapshot(row?: Franchise | AdminEpisode, orderVersion?: string): Draft {
  const base: Values = {
    name: row?.name ?? '', status: row?.status ?? 'DRAFT',
    slug: row && 'slug' in row ? row.slug : '', description: row && 'description' in row ? row.description ?? '' : '',
    displayLabel: row && 'displayLabel' in row ? row.displayLabel ?? '' : '',
    synopsis: row && 'synopsis' in row ? row.synopsis ?? '' : ''
  };
  // An append depends on membership. Editing an existing row depends on that row alone.
  return { base, values: base, version: row?.version, orderVersion: row ? undefined : orderVersion, slugEdited: !!row };
}

export function CatalogEditor({ titleId, current, orderVersion, film, mutate, cancel }: Props) {
  const api = useApiClient();
  const episode = !!titleId;
  const key = (titleId ? 'episode/' + titleId + '/' : 'franchise/') + (current?.id ?? 'new');
  const { draft, setDraft, keep, discard, restored } = useSessionDraft(key, () => snapshot(current, orderVersion));
  const { base, values, review } = draft;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const sending = useRef(false);
  const close = () => {
    discard();
    cancel();
  };
  const dirty = !!review || JSON.stringify(values) !== JSON.stringify(base);
  const sync = useDraftSync({
    slot: key, value: draft, dirty, reset: () => setDraft(snapshot(current, orderVersion)),
    checkRestore: async (saved, signal) => {
      if (saved.review || (!current && !titleId)) return saved;
      if (current) {
        const latest = titleId ? await getAdminEpisode(api, current.id, signal)
          : (await getFranchise(api, current.id, signal)).franchise;
        if (latest.id !== current.id || (titleId && (!('titleId' in latest) || latest.titleId !== titleId))) {
          throw new Error('Unexpected catalog resource');
        }
        return saved.version === revision(latest.version) ? saved : { ...saved, review: 'conflict' as const };
      }
      const latest = await loadAll<AdminEpisode>(api, episodesPath(titleId!), signal);
      return saved.orderVersion === latest.orderVersion ? saved : { ...saved, review: 'conflict' as const };
    },
    restore: saved => setDraft(saved)
  });
  const abandon = async () => {
    if (await sync.remove()) close();
  };
  function change(patch: Partial<Values>) {
    const slugEdited = draft.slugEdited || patch.slug !== undefined;
    const next = { ...values, ...patch };
    if (!episode && !slugEdited) next.slug = slugify(next.name);
    setDraft({ ...draft, values: next, slugEdited });
    setMessage('');
  }
  async function save() {
    if (sending.current || review) return;
    if (episode && !film && base.status !== 'PUBLISHED' && values.status === 'PUBLISHED') {
      setError('Hãy lưu bản nháp và xác nhận công khai tại Tập phim.');
      return;
    }
    sending.current = true;
    setPending(true);
    setError(undefined);
    const path = titleId ? current ? episodePath(current.id) : episodesPath(titleId)
      : current ? franchisesPath + '/' + current.id : franchisesPath;
    const input = titleId ? {
      displayLabel: values.displayLabel.trim() || null, name: values.name.trim() || null,
      synopsis: values.synopsis.trim() || null, status: film ? 'PUBLISHED' : values.status
    } : {
      name: values.name.trim(), slug: values.slug, description: values.description.trim() || null, status: values.status
    };
    try {
      if (!await sync.prepare()) return;
      const response = await mutate(() => writeCatalog(api, current ? 'PUT' : 'POST', path, {
        ...input, ...(current ? { expectedVersion: revision(draft.version) }
          : episode ? { expectedOrderVersion: revision(draft.orderVersion) } : {})
      }));
      if (!await sync.remove(true)) return;
      if (current && response && typeof response === 'object' && 'version' in response
        && response.version === draft.version) {
        discard();
        setDraft({ ...draft, values: base });
        setMessage(r.unchanged);
      } else close();
    } catch (reason) {
      if (conflict(reason) || uncertain(reason)) {
        setDraft({ ...draft, review: conflict(reason) ? 'conflict' : 'unknown' });
      } else setError(reason);
    } finally {
      sync.resume();
      sending.current = false;
      setPending(false);
    }
  }
  async function read() {
    if (titleId) {
      const latest = await loadAll<AdminEpisode>(api, episodesPath(titleId));
      const item = latest.items.find(row => row.id === current?.id);
      if (current && !item) throw new Error('Missing episode');
      return { next: snapshot(item, latest.orderVersion),
        labels: latest.items.map(row => [row.displayLabel, row.name, row.id, row.version].join(' · ')) };
    }
    if (current) return { next: snapshot((await getFranchise(api, current.id)).franchise), labels: [] };
    const latest = await listFranchises(api);
    return { next: snapshot(), labels: latest.items.map(row => [row.name, row.slug, row.id, row.version].join(' · ')) };
  }
  const t = strings.admin;
  const legend = episode ? current ? t.editEpisode : t.newEpisode : current ? t.editFranchise : t.newFranchise;
  if (sync.hidden) return <>{sync.panel}</>;
  return <>
    {sync.panel}
    <DraftGuard dirty={dirty}
      pending={pending} keep={keep} discard={() => sync.remove()} />
    {restored && <p>{r.restored}</p>}
    {message && <p role="status">{message}</p>}
    {review && <RevisionReview mode={review} read={read}>
      {({ next, labels }, confirmed) => <>
        <p>{r.base} · {draft.version ?? draft.orderVersion} → {next.version ?? next.orderVersion}</p>
        {!current && <>
          <p>{r.checkList}</p>
          <ul>{labels.map(label => <li key={label}>{label}</li>)}</ul>
        </>}
        <Compare base={base} mine={values} latest={next.base} confirmed={confirmed} discard={abandon}
          fields={episode ? [
            { label: t.episodeLabel, keys: ['displayLabel'] }, { label: t.name, keys: ['name'] },
            { label: t.synopsis, keys: ['synopsis'] }, { label: t.status, keys: ['status'] }
          ] : [
            { label: t.name, keys: ['name'] }, { label: workspace.seriesCode, keys: ['slug'] },
            { label: t.description, keys: ['description'] }, { label: t.status, keys: ['status'] }
          ]}
          apply={values => {
            discard();
            setDraft({ ...next, values, slugEdited: true });
            setMessage(r.applied);
            requestAnimationFrame(() => form.current?.querySelector('input')?.focus());
          }} />
      </>}
    </RevisionReview>}
    {error != null && <ErrorState error={error} title={t.saveError} />}
    <form ref={form} onSubmit={event => {
      event.preventDefault();
      void save();
    }}>
      <fieldset className="grid gap-4 rounded-panel border border-line p-4" disabled={pending || !!review}>
        <legend>{legend}</legend>
        {episode && <Field id="episode-label" label={t.episodeLabel}>{props => <TextInput {...props}
          name="displayLabel" maxLength={50} value={values.displayLabel}
          onChange={event => change({ displayLabel: event.target.value })} />}</Field>}
        <Field id={episode ? 'episode-name' : 'franchise-name'} label={t.name}>{props => <TextInput {...props}
          name="name" required={!episode} maxLength={255} value={values.name}
          onChange={event => change({ name: event.target.value })} />}</Field>
        {episode ? <Field id="episode-synopsis" label={t.synopsis}>{props => <TextArea {...props} name="synopsis"
          maxLength={5000} value={values.synopsis} onChange={event => change({ synopsis: event.target.value })} />}
        </Field> : <>
          <Field id="franchise-slug" label={workspace.seriesCode}>{props => <TextInput {...props} name="slug" required
            maxLength={255} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={values.slug}
            onChange={event => change({ slug: event.target.value })} />}</Field>
          <Field id="franchise-description" label={t.description}>
            {props => <TextArea {...props} name="description" maxLength={5000} value={values.description}
              onChange={event => change({ description: event.target.value })} />}</Field>
        </>}
        {!film && <Field id="catalog-status" label={t.status}>
          {props => <Select {...props} name="status" value={values.status}
            onChange={event => change({ status: event.target.value as MovieStatus })}>
            {Object.entries(strings.catalogStatuses)
              .filter(([status]) => !episode || status !== 'PUBLISHED' || base.status === 'PUBLISHED').map(([status, title]) =>
              <option key={status} value={status}>{title}</option>)}
          </Select>}
        </Field>}
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} type="submit">{t.save}</Button>
          <Button variant="secondary" onClick={abandon}>{strings.common.cancel}</Button>
        </div>
      </fieldset>
    </form>
  </>;
}
