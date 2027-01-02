import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Button, LinkButton } from '../../../components/Button';
import { Pagination } from '../../../components/Pagination';
import { Select, TextInput } from '../../../components/Primitives';
import { ErrorState, LoadingState } from '../../../components/StateViews';
import { ApiRequestError } from '../../../lib/api/client';
import { ForbiddenPage } from '../../../pages/AccessPages';
import { queue as t } from '../../../strings/encoding';
import { useApiClient } from '../../auth/AuthContext';
import { adminTitleNavigation } from '../adminMovieNavigation';
import { episodeKey } from '../catalogAdminApi';
import { applyControl, canRetry, fetchQueue, priorities, queueLink, statuses,
  type Control, type QueueItem, type Result } from '../encodingQueue';
import { movieKeys } from '../moviesApi';
import './encoding.css';

function description(item: QueueItem) {
  return [item.titleName, item.partLabel, t.position(item.ordinal, item.episodeLabel)].filter(Boolean).join(' · ');
}

function Details({ item }: { item: QueueItem }) {
  const fields = [[t.title, item.titleId], [t.episode, item.episodeId], [t.asset, item.id], [t.job, item.jobId]];
  const times = [[t.created, item.createdAt], [t.queued, item.queuedAt], [t.started, item.startedAt],
    [t.finished, item.finishedAt], [t.beat, item.heartbeatAt]];
  return <details className="text-sm text-text-muted">
    <summary className="w-fit cursor-pointer text-accent">{t.details}</summary>
    <dl className="grid gap-1 py-2">
      {fields.map(([label, id]) => id && <div key={label}><dt>{label}</dt><dd>{id}</dd></div>)}
      {times.map(([label, time]) => time && <div key={label}>
        <dt>{label}</dt><dd><time dateTime={time}>{new Date(time).toLocaleString('vi-VN')}</time></dd>
      </div>)}
    </dl>
    <p>{[item.codec, item.width && item.height ? `${item.width} × ${item.height}` : null,
      item.durationSeconds != null ? t.seconds(item.durationSeconds) : null].filter(Boolean).join(' · ')}</p>
  </details>;
}

function QueueRow({ row, selected, toggle, ask, disabled }: {
  row: QueueItem; selected: boolean; toggle: () => void; ask: (command: Control) => void; disabled: boolean;
}) {
  const { origin } = adminTitleNavigation(useLocation().state);
  const reason = Object.entries(t.errors).find(([key]) => key === row.failureCode)?.[1] ?? t.errors.INTERNAL_ERROR;
  const editable = row.jobId && row.revision !== null && row.status === 'QUEUED';
  return <li className="encoding-row">
    <div className="grid min-w-0 content-start gap-2">
      <Link state={origin} className="font-semibold hover:underline" to={`/admin/titles/${row.titleId}/episodes`}>
        {description(row)}
      </Link>
      <span className="text-sm text-text-muted">
        {[row.newest && t.newest, row.current && t.current, row.superseded && t.previous,
          row.attempt && `${t.attempt} ${row.attempt}`].filter(Boolean).join(' · ')}
      </span>
      <Details item={row} />
    </div>
    <div className="grid min-w-0 content-start gap-1 text-sm">
      <strong className={row.status === 'FAILED' ? 'text-amber-200' : 'text-accent'}>
        {t.phase[row.phase]}{row.rank !== null && ` · ${t.rank(row.rank)}`}
      </strong>
      {row.status === 'FAILED' && <p>{reason}</p>}
      {row.reasons.map(reason => <span key={reason}>{t.reason[reason]}</span>)}
      {row.effectivePriority && <span>{t.effective} · {t.level[row.effectivePriority]}</span>}
      {editable && row.eligibleSeconds !== null && <span>{t.wait(row.eligibleSeconds)}</span>}
    </div>
    <fieldset disabled={disabled} className="grid min-w-0 content-start gap-2" aria-label={description(row)}>
      {editable && row.priority && <>
        <label className="grid min-w-0 gap-1 text-sm">{t.priority}
          <Select value={row.priority} onChange={event => {
            const priority = priorities.find(key => key === event.target.value);
            if (priority) ask({ kind: 'job', action: 'PRIORITY', item: row, priority });
          }}>{priorities.map(p => <option key={p} value={p}>{t.level[p]}</option>)}</Select>
        </label>
        <Button variant="secondary" onClick={() => ask({ kind: 'job', item: row,
          action: row.held ? 'RELEASE' : 'HOLD' })}>{row.held ? t.action.RELEASE : t.action.HOLD}</Button>
      </>}
      {(editable || row.phase === 'RUNNING') && <Button variant="ghost"
        onClick={() => ask({ kind: 'job', action: 'CANCEL', item: row })}>{t.action.CANCEL}</Button>}
      {canRetry(row) && <>
        <label className="flex items-center gap-2"><input type="checkbox" checked={selected} onChange={toggle} />
          {t.select}
        </label>
        <Button variant="secondary" onClick={() => ask({ kind: 'retry', items: [row] })}>{t.selected(1)}</Button>
      </>}
      <Link className="text-sm text-accent underline" state={origin}
        to={'/admin/titles/' + row.titleId + '/episodes?episode=' + row.episodeId + '&mode=versions'}>Phiên bản của tập</Link>
      <Link className="text-sm text-accent underline" state={origin} to={queueLink(row.titleId, row.episodeId)}>
        {t.reconcile}
      </Link>
    </fieldset>
  </li>;
}

function Confirmation({ command, pending, submit, back }: {
  command: Control; pending: boolean; submit: () => void; back: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const items = command.kind === 'retry' ? command.items : command.kind === 'job' ? [command.item] : [];
  const action = command.kind === 'gate' ? command.paused ? t.pause : t.resume
    : command.kind === 'retry' ? t.selected(items.length) : t.action[command.action];
  return <section className="encoding-panel grid gap-3" aria-labelledby="control-action">
    <h2 ref={heading} tabIndex={-1} id="control-action" className="text-xl font-bold">{action}</h2>
    {command.kind === 'gate' && <p>{command.paused ? t.pauseHelp : t.resumeHelp}</p>}
    {command.kind === 'retry' && <p>{t.retryHelp}</p>}
    {command.kind === 'job' && command.action === 'CANCEL' && <p>{t.cancelHelp}</p>}
    {command.kind === 'job' && command.priority && <p>{t.priority} · {t.level[command.priority]}</p>}
    {items.map(item => <p key={item.id}>{description(item)}
      <span className="block text-sm text-text-muted">{t.episode} · {item.episodeId} · {t.job} · {item.jobId}</span>
      <span className="block text-sm text-text-muted">{t.asset} · {item.id} · {t.attempt} {item.attempt}</span>
    </p>)}
    <div className="flex flex-wrap gap-2">
      <Button disabled={pending} variant="secondary" onClick={back}>{t.back}</Button>
      <Button loading={pending} onClick={submit}>{pending ? t.processing : t.confirm}</Button>
    </div>
  </section>;
}

export default function AdminQueuePage() {
  const [params, setParams] = useSearchParams();
  const { key } = useLocation();
  const next = params.get('view') === 'NEXT';
  const search = new URLSearchParams(params);
  if (!search.has('view')) search.set('view', 'HISTORY');
  const query = search.toString();
  const apiClient = useApiClient();
  const cache = useQueryClient();
  const [command, ask] = useState<Control | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [pending, setPending] = useState(false);
  const [selection, select] = useState<QueueItem[]>([]);
  const [entry, setEntry] = useState(key);
  const controller = useRef<AbortController>();
  const title = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  if (entry !== key) {
    setEntry(key);
    select([]);
    ask(null);
  }
  useEffect(() => () => controller.current?.abort(), []);
  const { data, isFetching, isPending, isError, error, refetch } = useQuery({
    queryKey: ['encoding-queue', query], queryFn: ({ signal }) => fetchQueue(apiClient, query, signal),
    retry: false, refetchInterval: command || pending ? false : 10_000
  });
  const update = (changes: Record<string, string>) => {
    const updated = new URLSearchParams(params);
    updated.delete('page');
    for (const [name, value] of Object.entries(changes)) {
      if (value) updated.set(name, value);
      else updated.delete(name);
    }
    setParams(updated);
    title.current?.focus();
  };
  const submit = async () => {
    if (controller.current || !command) return;
    const request = new AbortController();
    controller.current = request;
    setPending(true);
    const outcomes = await applyControl(apiClient, command, request.signal);
    if (request.signal.aborted) return;
    setResults(outcomes);
    select([]);
    ask(null);
    await Promise.all([['encoding-queue'], movieKeys.all, episodeKey].map(queryKey =>
      cache.invalidateQueries({ queryKey })));
    controller.current = undefined;
    setPending(false);
    summary.current?.focus();
  };
  if (error instanceof ApiRequestError && error.status === 403) return <ForbiddenPage />;
  const selected = data?.items.filter(item => canRetry(item) && selection.some(previous =>
    previous.id === item.id && item.jobId === previous.jobId && item.revision === previous.revision)) ?? [];
  const reasons = [data?.paused && t.reason.QUEUE_PAUSED, data?.diskPaused && t.reason.DISK_PAUSED,
    data?.backupBlocked && t.reason.BACKUP_BLOCKED, data?.writerUnknown && t.reason.WRITER_UNKNOWN];
  const locked = pending || !!command || isError || isFetching;
  return <section className="encoding grid min-w-0 grid-cols-1 gap-5">
    <header className="grid gap-3">
      <h1 className="text-page font-bold" ref={title} tabIndex={-1}>{t.heading}</h1>
      <div className="flex flex-wrap gap-2">
        <Button variant={next ? 'secondary' : 'primary'} aria-pressed={!next} disabled={pending}
          onClick={() => update({ view: 'HISTORY' })}>{t.history}</Button>
        <Button variant={next ? 'primary' : 'secondary'} aria-pressed={next} disabled={pending}
          onClick={() => update({ view: 'NEXT', status: '' })}>{t.next}</Button>
        <Button variant="ghost" disabled={locked} onClick={() => void refetch()}>{t.refresh}</Button>
      </div>
      <p className="text-sm text-text-muted">{next ? t.order : t.newestFirst}</p>
    </header>
    <form key={query} onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      update({ titleId: String(values.get('titleId')).trim(), episodeId: String(values.get('episodeId')).trim(),
        status: String(values.get('status') ?? '') });
    }}>
      <fieldset className="encoding-fields" disabled={pending}>
        <label>{t.title}<TextInput name="titleId" defaultValue={params.get('titleId') ?? ''} /></label>
        <label>{t.episode}<TextInput name="episodeId" defaultValue={params.get('episodeId') ?? ''} /></label>
        {!next && <label>{t.status}<Select name="status" defaultValue={params.get('status') ?? ''}>
          <option value="">{t.all}</option>
          {statuses.map(status => <option key={status} value={status}>{t.phase[status]}</option>)}
        </Select></label>}
        <div className="flex flex-wrap gap-1">
          <Button type="submit" variant="secondary">{t.filters}</Button>
          <Button variant="ghost" onClick={() => setParams({})}>{t.reset}</Button>
        </div>
      </fieldset>
    </form>
    {isPending && <LoadingState label={t.loading} />}
    {isError && <ErrorState title={t.error} error={error} onRetry={() => void refetch()} />}
    <div ref={summary} tabIndex={-1} role="status" className="grid gap-2 empty:hidden">
      {results.map(({ item, outcome, requestId }, index) => <div key={index}>
        {item && <Link className="text-accent underline" to={queueLink(item.titleId, item.episodeId)}>
          {description(item)} · {item.id}
        </Link>} {t.result[outcome]} {requestId}
        {outcome === 'UNKNOWN' && <p>{t.check}</p>}
      </div>)}
    </div>
    {data && !isError && <>
      <div className="encoding-panel flex flex-wrap items-center justify-between gap-3">
        <div>
          <strong>{t.scope}</strong>
          <p className="text-amber-200">{reasons.filter(Boolean).join(' · ')}</p>
        </div>
        <Button variant="secondary" disabled={locked}
          onClick={() => ask({ kind: 'gate', revision: data.revision, paused: !data.paused })}>
          {data.paused ? t.resume : t.pause}
        </Button>
      </div>
      <p className="text-sm text-text-muted">{[t.total(data.page.totalElements),
        ...statuses.filter(s => data.counts[s]).map(s => `${t.phase[s]} ${data.counts[s]}`)].join(' · ')}</p>
      {command && <Confirmation command={command} pending={pending} submit={() => void submit()}
        back={() => {
          ask(null);
          title.current?.focus();
        }} />}
      {!command && selected.length > 0 && <div><Button disabled={locked}
        onClick={() => ask({ kind: 'retry', items: selected })}>{t.selected(selected.length)}</Button></div>}
      {!data.items.length && <p>{t.empty}</p>}
      <ol className="encoding-panel divide-y divide-line">
        {data.items.map(row => <QueueRow key={row.id} row={row} ask={ask} disabled={locked}
          selected={selected.includes(row)} toggle={() => select(selected.includes(row)
            ? selected.filter(item => item !== row) : [...selected, row])} />)}
      </ol>
      {data.page.page >= data.page.totalPages && data.page.page > 0
        ? <LinkButton variant="secondary" to={'/admin/queue?' + new URLSearchParams({
          ...Object.fromEntries(params), page: '0'
        })}>{t.back}</LinkButton>
        : <Pagination page={data.page.page + 1} totalPages={data.page.totalPages}
          onPageChange={page => update({ page: String(page - 1) })} />}
    </>}
  </section>;
}
