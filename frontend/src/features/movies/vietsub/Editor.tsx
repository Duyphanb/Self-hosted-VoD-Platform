import { vietnameseStrings } from '../../../strings/vi';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import { errorSummary } from '../../../lib/api/errorDetails';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/Button';
import { ApiRequestError } from '../../../lib/api/client';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { inspectFile, InvalidSubtitleError, type SubtitleCue } from '../../player/subtitleCues';
import type { AdminEpisode } from '../catalogAdminApi';
import { canCheckDecision, conflict, fitsReviewBody, readSnapshot, readTimeline, StaleMapping, unchanged, writeChange,
  readDecision, readManagement, removeWithoutPreview, revokeDecision, withdrawal,
  type Change, type DecisionSnapshot, type Management, type Snapshot, type Timeline } from './adminApi';
import type { Row } from './matching';
import { Review } from './Review';
import { sameTimeline, shift } from './timing';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  episode: AdminEpisode;
  editable: boolean;
  row?: Row;
  reviewing?: boolean;
  markerEpisodes?: AdminEpisode[];
  managementOnly?: boolean;
  onDirty?: (dirty: boolean) => void;
  report: (preview?: Snapshot, message?: string, cut?: string) => void;
  refresh: (reopen?: boolean) => Promise<void>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}

interface Draft {
  snapshot: Snapshot;
  timeline?: Timeline;
  undo?: { delta: number; original: Timeline };
}

function withRequestId(message: string, error: unknown) {
  const requestId = error instanceof ApiRequestError ? error.apiError?.requestId : null;
  return errorSummary({ message, requestId: requestId ?? null });
}

function failure(error: unknown) {
  return withRequestId(failureMessage(error), error);
}

function failureMessage(error: unknown) {
  if (error instanceof ApiRequestError && error.status === 413) return t.tooLarge;
  const number = error instanceof InvalidSubtitleError ? error.cueNumber
    : error instanceof ApiRequestError && /^file\.cue\.\d+$/.test(error.apiError?.message ?? '')
      ? error.apiError?.message.split('.').pop() : undefined;
  if (number) return t.invalidCue(number);
  if (error instanceof InvalidSubtitleError) return t.invalidFile;
  if (conflict(error)) return t.conflict;
  if (error instanceof ApiRequestError && error.status === 400) return t.invalidReview;
  return t.uncertain;
}

export function Editor({
  episode, editable, row, report, refresh, busy, setBusy, reviewing = true, onDirty, managementOnly = false,
  markerEpisodes
}: Props) {
  const client = useApiClient();
  useAuth();
  const [identity] = useState(() => client.getAuthenticationSnapshot()!);
  const [draft, show] = useState<Draft>();
  const [notice, notify] = useState(managementOnly ? 'Bản đã ngừng sử dụng. Chỉ cho phép gỡ tệp và thu hồi.' : '');
  const [stopped, setStopped] = useState(managementOnly);
  const [approval, setApproval] = useState<DecisionSnapshot | Management>();
  const decisionRun = useRef<AbortController>();
  const status = useRef<HTMLParagraphElement>(null);
  const [round, reopen] = useState(0);
  const controller = useRef<AbortController>();
  const current = client.getAuthenticationSnapshot();
  const valid = !!current && !!identity && current.userId === identity.userId
    && current.generation === identity.generation;
  const invalid = useCallback((error?: unknown) => {
    controller.current?.abort();
    show(undefined);
    onDirty?.(false);
    setStopped(canCheckDecision(error));
    const message = withRequestId(t.stopped, error);
    notify(message);
    report(undefined, message);
  }, [report, onDirty]);

  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await readSnapshot(client, identity, episode, signal);
    const timeline = await readTimeline(client, identity, snapshot, signal).catch(error => {
      // ADR-019 D1 invalidates stale revisions. An unreadable payload alone still allows withdrawal.
      if (signal.aborted || !canCheckDecision(error) || conflict(error)) throw error;
      return undefined;
    });
    return { snapshot, timeline };
  }, [client, identity, episode]);

  useEffect(() => {
    if (!valid) return;
    if (managementOnly) return () => decisionRun.current?.abort();
    const run = new AbortController();
    controller.current = run;
    void load(run.signal).then(data => {
      if (run.signal.aborted) return;
      setStopped(false);
      show(data);
      report(data.snapshot, data.timeline ? undefined : t.cannotRead);
    }).catch(error => {
      if (run.signal.aborted) return;
      setStopped(canCheckDecision(error));
      notify(failure(error));
      report(undefined, failure(error));
    });
    return () => {
      run.abort();
      decisionRun.current?.abort();
    };
  }, [load, report, round, valid, managementOnly]);

  if (!valid) return null;
  const check = (expected: DecisionSnapshot, reason: string, roots?: string[]) =>
    void resolve({ kind: 'revoke', expected, reason, roots });
  // Stop Preview first. An asset withdrawal remains available even when inventory cannot be read.
  const resolve = async (action: { kind: 'decision' } | { kind: 'manage' }
    | { kind: 'remove'; expected: Management; id: string }
    | { kind: 'revoke'; expected: DecisionSnapshot; reason: string; roots?: string[] }) => {
    if (!reviewing || busy || decisionRun.current) return;
    if (action.kind === 'remove' && !editable) return;
    if (action.kind === 'revoke' && !fitsReviewBody(action.expected, withdrawal(action.reason, action.roots))) {
      notify(t.evidenceLimit);
      return;
    }
    const run = new AbortController();
    decisionRun.current = run;
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(25_000)]);
    setBusy(true);
    onDirty?.(false);
    setApproval(undefined);
    show(undefined);
    notify(t.saving);
    try {
      if (action.kind === 'manage' || action.kind === 'remove') {
        const next = action.kind === 'manage' ? await readManagement(client, identity, episode, signal)
          : await removeWithoutPreview(client, identity, episode, action.expected, action.id, signal);
        signal.throwIfAborted();
        setApproval(next);
        notify(action.kind === 'remove' ? t.readBack(next.setRevision, next.reviewRevision)
          : next.managed.length ? copy.uploaded : 'Bản này không có phụ đề rời.');
        return;
      }
      if (action.kind === 'decision') {
        const decision = await readDecision(client, identity, episode, signal);
        signal.throwIfAborted();
        if (decision.status === 'APPROVED') setApproval(decision);
        notify(decision.status === 'APPROVED' ? t.status.APPROVED : t.noApproval);
        return;
      }
      await revokeDecision(client, identity, episode, action.expected, action.reason, signal, action.roots);
      signal.throwIfAborted();
      setStopped(managementOnly);
      notify(t.withdrawn);
      report(undefined, t.withdrawn);
      await refresh().catch(() => notify(t.withdrawn + ' ' + t.readFailed));
    } catch (error) {
      if (run.signal.aborted) return;
      setStopped(canCheckDecision(error));
      const message = withRequestId(conflict(error) || !canCheckDecision(error) ? t.conflict : t.uncertain, error);
      notify(message);
      report(undefined, message);
    } finally {
      decisionRun.current = undefined;
      setBusy(false);
      if (!run.signal.aborted) status.current?.focus();
    }
  };

  if (!draft) return <div className="grid gap-3">
    <p role="status" ref={status} tabIndex={-1}>{notice || t.loading}</p>
    {notice && !managementOnly && <Button disabled={busy} onClick={() => {
      setStopped(false);
      onDirty?.(false);
      setApproval(undefined);
      notify('');
      void refresh(true).then(() => reopen(round + 1)).catch(error => {
        notify(withRequestId(t.readFailed, error));
      });
    }}>{t.reopen}</Button>}
    {reviewing && notice && stopped && <>
      <Button variant="secondary" disabled={busy} onClick={() => void resolve({ kind: 'manage' })}>
        Quản lý tệp và quyền nguồn
      </Button>
      <Button variant="secondary" disabled={busy} onClick={() => void resolve({ kind: 'decision' })}>
        {t.checkApproval}
      </Button>
    </>}
    {approval && <div hidden={!reviewing} onChange={() => onDirty?.(true)}>
      <p>{t.episodeNumber(approval.episodeId)} · {t.confirmAsset(approval.videoAssetId, approval.attempt)}</p>
      <p>{t.revisions(approval.setRevision, approval.reviewRevision)} · {t.status[approval.status]}</p>
      {'managed' in approval
        ? <ManagedTracks snapshot={approval} editable={editable} busy={busy} confirm={check}
            remove={id => void resolve({ kind: 'remove', expected: approval, id })} />
        : <Withdrawal approval={approval} busy={busy} confirm={check} />}
    </div>}
  </div>;

  const { snapshot, timeline } = draft;
  const save = async (change: Change, undo = false, cut?: string) => {
    const signal = controller.current!.signal;
    if (!reviewing || !editable || busy || signal.aborted) return;
    if (change.kind === 'decision' && !fitsReviewBody(snapshot, change.value)) {
      notify(t.evidenceLimit);
      return;
    }
    setBusy(true);
    notify('');
    let imported: SubtitleCue[] | undefined;
    let sent = false;
    try {
      if (change.kind === 'upload') imported = await inspectFile(change.file, snapshot.durationSeconds);
      const latest = await readSnapshot(client, identity, episode, signal);
      if (!unchanged(snapshot, latest)) throw new StaleMapping();
      sent = true;
      const updated = await writeChange(client, identity, snapshot, change, AbortSignal.any([
        signal, AbortSignal.timeout(25_000)
      ]));
      const next: Draft = await load(signal);
      if (signal.aborted) return;
      const { snapshot: fresh } = next;
      const expectedSet = BigInt(snapshot.setRevision) + (change.kind === 'decision' ? 0n : 1n);
      if (fresh.activationGeneration !== snapshot.activationGeneration || fresh.attempt !== snapshot.attempt
        || BigInt(fresh.setRevision) !== expectedSet
        || BigInt(fresh.reviewRevision) !== BigInt(snapshot.reviewRevision) + 1n) {
        throw new StaleMapping();
      }
      if (change.kind === 'decision' && fresh.status !== 'APPROVED') {
        throw new StaleMapping();
      }
      if (change.kind === 'offset') {
        if (!timeline || !next.timeline) throw new StaleMapping();
        const expected = undo ? draft.undo?.original : shift(timeline, change.delta);
        if (!unchanged(fresh, updated as Snapshot) || !expected || !sameTimeline(next.timeline, expected)
          || fresh.tracks.some(track => snapshot.tracks.some(old => old.id === track.id))) throw new StaleMapping();
        if (!undo) next.undo = { delta: -change.delta, original: timeline };
      }
      if (change.kind === 'upload') {
        const actual = next.timeline?.[change.forced ? 'signs' : 'dialogue'];
        if (JSON.stringify(actual) !== JSON.stringify(imported)) throw new StaleMapping();
      }
      show(next);
      onDirty?.(false);
      const message = t.readBack(fresh.setRevision, fresh.reviewRevision);
      notify(message);
      report(fresh, message, cut);
      if (change.kind === 'decision') await refresh();
    } catch (error) {
      if (signal.aborted) return;
      // Losing access retires the preview even before a write or while reconciling a lost response.
      if (!canCheckDecision(error)) return invalid(error);
      let message = failure(error);
      if (sent && !(error instanceof ApiRequestError || error instanceof StaleMapping)) {
        const readback = await load(signal).catch(reason => {
          if (!signal.aborted && !canCheckDecision(reason)) invalid(reason);
          if (conflict(reason)) message = failure(reason);
          return null;
        });
        if (signal.aborted) return;
        if (readback) {
          const { setRevision, reviewRevision } = readback.snapshot;
          message = t.lostResponse(setRevision, reviewRevision);
        }
      }
      const rejected = error instanceof ApiRequestError && [400, 413].includes(error.status);
      const stale = conflict(error) || (sent && !rejected);
      notify(message);
      report(stale ? undefined : snapshot, message);
      if (stale) {
        show(undefined);
        onDirty?.(false);
        setStopped(true);
        await refresh().catch(() => undefined);
      }
    } finally {
      setBusy(false);
    }
  };

  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <strong>{t.status[snapshot.status]}</strong>
      {!markerEpisodes && <p className="text-text-muted">{reviewing ? copy.reviewOnly : copy.readOnly}</p>}
    </div>
    {(busy || notice) && <p role="status">{busy ? t.saving : notice}</p>}
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-4" key={snapshot.reviewRevision}
      onChange={() => { if (reviewing) onDirty?.(true); }}>
      {reviewing && !editable && <p role="status">{t.requireDraft}</p>}
      {editable && !snapshot.hardCleanupRequired && <div hidden={!reviewing}>
        <ImportTrack snapshot={snapshot} row={row} save={(change, cut) => void save(change, false, cut)} />
      </div>}
      {snapshot.hardCleanupRequired && <p role="alert">Bản này có chữ trong hình. Gỡ hết phụ đề rời, sau đó kiểm tra
        và xác nhận lại chữ trong hình.</p>}
      {timeline ? <Review episode={episode} editable={editable} snapshot={snapshot} timeline={timeline}
        markerEpisodes={markerEpisodes} setBusy={setBusy}
        reviewing={reviewing} onDirty={onDirty} undo={draft.undo?.delta} save={save}
        identity={identity} onInvalid={invalid} /> : <>
        <p role="alert">{t.blocked}</p>
        <Button variant="secondary" onClick={() => {
          show(undefined);
          onDirty?.(false);
          notify('');
          reopen(round + 1);
        }}>{t.reload}</Button>
      </>}
      {(!!snapshot.managed.length || snapshot.status === 'APPROVED') && <details hidden={!reviewing}>
        <summary>{snapshot.status === 'APPROVED' ? copy.managed : copy.uploaded}</summary>
        <div className="grid gap-3 py-2">
          <ManagedTracks snapshot={snapshot} editable={editable} busy={busy} confirm={check}
            remove={id => void save({ kind: 'delete', id })} />
        </div>
      </details>}
    </fieldset>
    <details className="text-sm text-text-muted">
      <summary>{copy.info}</summary>
      <p>{t.episodeNumber(snapshot.episodeId)}</p>
      <p>{t.encode(snapshot.videoAssetId, snapshot.attempt, snapshot.durationSeconds)}</p>
      <p>{t.revisions(snapshot.setRevision, snapshot.reviewRevision)}</p>
    </details>
  </div>;
}

function ManagedTracks({ snapshot, editable, busy, confirm, remove }: {
  snapshot: Management;
  editable: boolean;
  busy: boolean;
  confirm: (expected: DecisionSnapshot, reason: string, roots?: string[]) => void;
  remove: (id: string) => void;
}) {
  return <div className="grid gap-3">
    {!!snapshot.managed.length && <p className="text-sm text-text-muted">
      {editable ? copy.editWarning : copy.manageHint}
    </p>}
    {snapshot.managed.map(track => <details key={track.id}>
      <summary>{t.trackSize(track.label, track.byteLength)}</summary>
      {track.blockedReason && <p>{track.blockedReason === 'HARD_OVERLAY'
        ? 'Đã chặn phụ đề rời để tránh chồng lên chữ trong hình.'
        : 'Quyền sử dụng đã bị thu hồi. Gỡ tệp này hoặc thay bằng nguồn độc lập.'}</p>}
      <Button disabled={!editable} variant="secondary" onClick={() => remove(track.id)}>
        {t.confirmDelete(track.label)}
      </Button>
    </details>)}
    {(snapshot.status === 'APPROVED' || snapshot.managed.some(track => track.blockedReason !== 'RIGHTS_REVOKED')) && <>
      <p>{copy.withdrawalHint}</p>
      <Withdrawal approval={snapshot} tracks={snapshot.managed} busy={busy} confirm={confirm} />
    </>}
  </div>;
}

function Withdrawal({ approval, busy, confirm, tracks = [] }: {
  tracks?: Snapshot['managed'];
  approval: DecisionSnapshot;
  busy: boolean;
  confirm: (expected: DecisionSnapshot, reason: string, roots?: string[]) => void;
}) {
  return <form className="grid gap-3" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason')).trim();
    const roots = [...new Set(form.getAll('root').map(String))];
    if (reason && (roots.length || approval.status === 'APPROVED')) confirm(approval, reason, roots);
  }}>
    {tracks.some(track => track.blockedReason !== 'RIGHTS_REVOKED') && <fieldset>
      <legend>{approval.status === 'APPROVED' ? 'Để trống để chỉ thu hồi duyệt bản này.' : 'Chọn nguồn cần thu hồi.'}</legend>
      <p>Thu hồi quyền nguồn sẽ dừng mọi bản sao dùng nguồn đó và đưa bản đang công khai về nháp nếu bị ảnh hưởng.</p>
      {tracks.filter(track => track.blockedReason !== 'RIGHTS_REVOKED').map(track => <label key={track.id}>
        <input type="checkbox" name="root" value={track.rightsRootId} /> Thu hồi quyền nguồn {track.label}
      </label>)}
    </fieldset>}
    <label>{t.revokeReason}<input required name="reason" pattern=".*\S.*" disabled={busy} /></label>
    <Button type="submit" variant="secondary" disabled={busy}>{t.revoke}</Button>
  </form>;
}

function ImportTrack({ snapshot, row, save }: {
  snapshot: Snapshot; row?: Row; save: (change: Change, cut: string) => void;
}) {
  const [picked, pick] = useState<File>();
  const [signs, setSigns] = useState(false);
  const file = row?.file ?? picked;
  const forced = row?.forced ?? signs;
  const existing = snapshot.managed.find(track => track.forced === forced);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const rightsNote = String(values.get('rights')).trim();
    const cut = String(values.get('cut')).trim();
    if (file && rightsNote && cut) {
      save({ kind: 'upload', file, forced, rightsNote }, cut);
    }
  };
  return <div className="grid min-w-0 gap-3 rounded-panel border border-line p-4">
    {!row && <>
      <label>Thêm phụ đề cho bản này (SRT/VTT)
        <input className="w-full min-w-0" type="file" accept=".srt,.vtt"
          onChange={event => pick(event.currentTarget.files?.[0])} />
      </label>
      <label><input type="checkbox" checked={signs} onChange={event => setSigns(event.target.checked)} />
        {t.signs}
      </label>
    </>}
    {file && <form className="grid gap-3" onSubmit={submit} key={JSON.stringify([file.name, file.lastModified, forced])}>
      <p className="text-sm text-text-muted">{copy.editWarning}</p>
      <div className="review-grid">
        <label>{t.checkedCut}<input name="cut" required pattern=".*\S.*" /></label>
        <label>{t.rights}<input name="rights" required maxLength={512} pattern=".*\S.*" /></label>
      </div>
      <Button type="submit">{t.confirmFile(!!existing, forced)}</Button>
    </form>}
  </div>;
}
