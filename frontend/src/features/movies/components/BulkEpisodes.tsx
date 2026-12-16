import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { Field, Select, TextArea, TextInput } from '../../../components/Primitives';
import { ApiRequestError } from '../../../lib/api/client';
import { errorDetails, errorSummary } from '../../../lib/api/errorDetails';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useApiClient } from '../../auth/AuthContext';
import { episodeKey, episodesPath, franchiseKey, type AdminEpisode } from '../catalogAdminApi';
import { movieKeys } from '../moviesApi';
import { previewEpisodes, suggestedStart, type BulkDraft, type PreviewError } from '../bulkEpisodePreview';

const text = strings.bulk;
const presets = [['{n}', text.number], ['SP{n}', text.special], ['OVA{n}', 'OVA']];
type Props = {
  titleId: string;
  title: string;
  items: AdminEpisode[];
  refresh: () => Promise<void>;
  close: (success?: string, reconcile?: boolean) => void;
};

function failureInfo(reason: unknown) {
  const api = reason instanceof ApiRequestError ? reason.apiError : null;
  const duplicate = api?.code === 'EPISODE_LABEL_CONFLICT';
  const changed = api?.code === 'TITLE_CONTENT_TYPE_CONFLICT' || api?.code === 'EPISODE_ORDER_CONFLICT';
  const unknown = !api || api.status >= 500;
  const message = duplicate ? text.conflict : changed ? text.changed : unknown ? text.unknown
    : errorDetails(reason).message;
  const errors: PreviewError[] = [];
  for (const field of api?.fieldErrors ?? []) {
    const row = /^episodes\[(\d+)\]/.exec(field.field);
    if (row) errors.push({ target: `bulk-row-${row[1]}`, message: duplicate ? text.taken : text.rejected });
  }
  return { message: errorSummary({ message, requestId: api?.requestId ?? null }), errors,
    needsRefresh: duplicate || changed || unknown };
}

export function BulkEpisodes({ titleId, title, items, refresh, close }: Props) {
  const api = useApiClient();
  const cache = useQueryClient();
  const [suggestion] = useState(() => suggestedStart(items));
  const [draft, setDraft] = useState<BulkDraft>({
    from: suggestion, to: '', paste: false, names: '', pattern: '{n}'
  });
  const [started, setStarted] = useState(false);
  const [preset, setPreset] = useState('{n}');
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof failureInfo> | null>(null);
  const [refreshed, setRefreshed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLInputElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const { rows, errors: local, highest } = previewEpisodes(draft, items);
  const errors = started ? [...local, ...(failure?.errors ?? [])] : [];
  const n = rows.length;
  const labels = n > 1 ? `${rows[0].displayLabel}–${rows[n - 1].displayLabel}` : rows[0]?.displayLabel;
  const caption = started ? text.preview(n, errors.length) : '';
  const locked = busy || !!failure?.needsRefresh;

  useEffect(() => start.current?.focus(), []);
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(caption), 500);
    return () => clearTimeout(timer);
  }, [caption, draft]);
  useEffect(() => {
    if (failure || refreshed) summary.current?.focus();
  }, [failure, refreshed]);

  const update = (patch: Partial<BulkDraft>) => {
    setStarted(true);
    setFailure(null);
    setRefreshed(false);
    setDraft(current => ({ ...current, ...patch }));
  };

  async function reload() {
    setBusy(true);
    try {
      await refresh();
      setFailure(null);
      setRefreshed(true);
    } catch {
      // Keep the original result (known rejection or uncertain commit) while the page reports the GET error.
      summary.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (sending.current || locked || errors.length || !n) return;
    sending.current = true;
    setBusy(true);
    try {
      const response = await api.request<{ items: AdminEpisode[] }>(`${episodesPath(titleId)}/bulk`, {
        method: 'POST', authenticated: true, json: { episodes: rows }
      });
      if (!Array.isArray(response?.items) || response.items.length !== n
        || response.items.some((item, i) => item.status !== 'DRAFT' || item.displayLabel !== rows[i].displayLabel)) {
        throw new Error('Invalid bulk response');
      }
      await Promise.all([episodeKey, movieKeys.all, franchiseKey].map(queryKey =>
        cache.invalidateQueries({ queryKey })));
      close(text.success(n, labels));
    } catch (reason) {
      setConfirm(false);
      setFailure(failureInfo(reason));
      setBusy(false);
      sending.current = false;
    }
  }

  function fieldError(target: string) {
    return errors.find(error => error.target === target)?.message;
  }

  return <section id="bulk" aria-labelledby="bulk-heading"
    className="grid min-w-0 gap-4 rounded-panel border border-line bg-raised p-4 [overflow-wrap:anywhere]">
    <h2 id="bulk-heading" className="text-xl font-semibold">{text.open}</h2>
    <p className="text-text-muted">{text.help}</p>
    <fieldset onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement && errors.length) {
        event.preventDefault();
        summary.current?.focus();
      }
    }} disabled={locked} className="grid min-w-0 gap-4">
      <legend className="sr-only">{text.mode}</legend>
      <div className="flex flex-wrap gap-4">
        {[false, true].map(paste => <label key={String(paste)} className="flex min-h-9 items-center gap-2">
          <input type="radio" className="size-6" name="mode" checked={draft.paste === paste}
            ref={paste ? undefined : start} onChange={() => update({ paste })} />
          {paste ? text.paste : text.range}
        </label>)}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Field id="bulk-from" label={draft.paste ? text.start : text.from} error={fieldError('bulk-from')}
          help={items.length && suggestion && suggestion === suggestedStart(items)
            ? text.suggested(suggestion) : undefined}>
          {props => <TextInput {...props} inputMode="numeric" value={draft.from}
            onChange={event => update({ from: event.target.value })} />}
        </Field>
        {!draft.paste && <Field id="bulk-to" label={text.to} error={fieldError('bulk-to')}>
          {props => <TextInput {...props} inputMode="numeric" value={draft.to}
            onChange={event => update({ to: event.target.value })} />}
        </Field>}
        <Field id="bulk-preset" label={text.preset}>{props =>
          <Select {...props} value={preset} onChange={event => {
            setPreset(event.target.value);
            update({ pattern: event.target.value || draft.pattern });
          }}>
            {presets.map(([value, name]) => <option value={value} key={value}>{name} · {value}</option>)}
            <option value="">{text.custom}</option>
          </Select>}
        </Field>
        <Field id="bulk-pattern" label={text.pattern} help={text.patternHint} error={fieldError('bulk-pattern')}>
          {props => <TextInput {...props} readOnly={!!preset} value={draft.pattern} maxLength={200}
            onChange={event => update({ pattern: event.target.value })} />}
        </Field>
      </div>
      <Field id="bulk-names" label={draft.paste ? text.list : text.names} help={text.hint}
        error={fieldError('bulk-names')}>{props =>
          <TextArea {...props} rows={4} value={draft.names}
            onChange={event => update({ names: event.target.value })} />}
      </Field>
    </fieldset>
    {(failure || refreshed || errors.length > 0) && <div tabIndex={-1} ref={summary}
      className="grid min-w-0 gap-2 rounded-control border border-control-boundary p-3">
      {failure && <p role="alert">{failure.message}</p>}
      {refreshed && <p role="status">{text.refreshed}</p>}
      {!!errors.length && <>
        <p className="font-semibold text-danger">{text.errors(errors.length)}</p>
        <ul className="max-h-40 overflow-auto">
          {errors.map(({ target, message }, index) => {
            const i = Number(target.replace('bulk-row-', ''));
            const row = rows[i];
            return <li key={index}><a href={`#${target}`} className="inline-block min-h-6 underline"
              onClick={event => {
                event.preventDefault();
                if (row) flushSync(() => setExpanded(true));
                document.getElementById(target)?.focus();
              }}>{row && text.row(highest + i + 1, row.displayLabel) + ' · '}{message}</a></li>;
          })}
        </ul>
      </>}
      {failure?.needsRefresh && <div><Button loading={busy} onClick={() => void reload()}>{text.refresh}</Button></div>}
    </div>}
    <div role="status" className="sr-only">{announcement}</div>
    {n > 0 && <div tabIndex={0} role="region" aria-labelledby="bulk-caption" className="max-h-80 overflow-auto">
      <table className="w-full min-w-[34rem] table-fixed text-left text-metadata tabular-nums">
        <caption id="bulk-caption" className="pb-2 text-left font-semibold">{caption}</caption>
        <thead><tr>{[text.order, text.label, text.name, strings.admin.status, text.check].map(header =>
          <th key={header} className="p-2" scope="col">{header}</th>)}</tr></thead>
        <tbody>{rows.slice(0, expanded ? n : 6).map((row, i) => {
          const id = `bulk-row-${i}`;
          const reason = fieldError(id);
          return <tr key={id} id={id} tabIndex={-1} className="border-t border-line">
            <td className="p-2">{highest + i + 1}</td><td className="p-2 whitespace-pre-wrap">{row.displayLabel}</td>
            <td className="p-2">{row.name ?? text.unnamed}</td><td className="p-2">{strings.catalogStatuses.DRAFT}</td>
            <td className={reason ? 'p-2 text-danger' : 'p-2 text-success'}>{reason ?? text.valid}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {n > 6 && <div><Button variant="secondary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? text.collapse : text.expand(n)}
    </Button></div>}
    <div className="flex flex-wrap gap-3">
      <Button aria-haspopup="dialog" disabled={locked || !!errors.length || !n} onClick={() => setConfirm(true)}>
        {n ? text.create(n) : text.createDrafts}…
      </Button>
      <Button variant="secondary" disabled={busy} onClick={() => close(undefined, failure?.needsRefresh)}>
        {strings.common.cancel}
      </Button>
    </div>
    {confirm && <Dialog labelledBy="bulk-question" describedBy="bulk-info" dialogRef={dialog}
      initialFocusRef={cancel} onEscape={() => { if (!sending.current) setConfirm(false); }}>
      <h2 id="bulk-question" className="text-xl font-semibold">{text.confirm(n)}</h2>
      <p id="bulk-info" className="my-4">{text.summary(title, labels)}</p>
      {busy && <p role="status">{text.pending}</p>}
      <div className="flex flex-wrap justify-end gap-3">
        <Button ref={cancel} variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>
          {strings.common.cancel}
        </Button>
        <Button loading={busy} disabled={!!errors.length} onClick={() => void submit()}>{text.create(n)}</Button>
      </div>
    </Dialog>}
  </section>;
}
