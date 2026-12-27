import { vietnameseStrings } from '../../../strings/vi';
import { errorSummary } from '../../../lib/api/errorDetails';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/Button';
import { ApiRequestError, AuthenticationSupersededError, type AuthenticationSnapshot } from '../../../lib/api/client';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { inspectFile, InvalidSubtitleError, type SubtitleCue } from '../../player/subtitleCues';
import type { AdminEpisode } from '../catalogAdminApi';
import { conflict, fitsReviewBody, readSnapshot, readTimeline, StaleMapping, unchanged, writeChange,
  readDecision, revokeDecision, type Change, type DecisionSnapshot, type Snapshot, type Timeline } from './adminApi';
import type { Row } from './matching';
import { Review } from './Review';
import { sameTimeline, shift } from './timing';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  episode: AdminEpisode;
  editable: boolean;
  row?: Row;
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

function canCheckDecision(error: unknown) {
  return !(error instanceof AuthenticationSupersededError
    || (error instanceof ApiRequestError && [401, 403].includes(error.status)));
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

export function Editor({ episode, editable, row, report, refresh, busy, setBusy }: Props) {
  const client = useApiClient();
  useAuth();
  const [identity] = useState(() => client.getAuthenticationSnapshot()!);
  const [draft, show] = useState<Draft>();
  const [notice, notify] = useState('');
  const [stopped, setStopped] = useState(false);
  const [round, reopen] = useState(0);
  const controller = useRef<AbortController>();
  const current = client.getAuthenticationSnapshot();
  const valid = !!current && !!identity && current.userId === identity.userId
    && current.generation === identity.generation;
  const invalid = useCallback((error?: unknown) => {
    controller.current?.abort();
    show(undefined);
    setStopped(canCheckDecision(error));
    const message = withRequestId(t.stopped, error);
    notify(message);
    report(undefined, message);
  }, [report]);

  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await readSnapshot(client, identity, episode, signal);
    // A broken payload blocks preview and approval, but must not block withdrawal (ADR-019 D1).
    const timeline = await readTimeline(client, identity, snapshot, signal).catch(error => {
      if (signal.aborted || !canCheckDecision(error)) throw error;
      return undefined;
    });
    return { snapshot, timeline };
  }, [client, identity, episode]);

  useEffect(() => {
    if (!valid) return;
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
    return () => run.abort();
  }, [load, report, round, valid]);

  if (!valid) return null;
  if (!draft) return <div className="grid gap-3">
    <p role="status">{notice || t.loading}</p>
    {notice && <Button disabled={busy} onClick={() => {
      setStopped(false);
      notify('');
      void refresh(true).then(() => reopen(round + 1)).catch(error => {
        notify(withRequestId(t.readFailed, error));
      });
    }}>{t.reopen}</Button>}
    {notice && stopped && <Withdrawal episode={episode} identity={identity}
      busy={busy} setBusy={setBusy} refresh={refresh} />}
  </div>;

  const { snapshot, timeline } = draft;
  const save = async (change: Change, undo = false, cut?: string) => {
    const signal = controller.current!.signal;
    if (busy || signal.aborted) return;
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
      if (fresh.attempt !== snapshot.attempt || BigInt(fresh.setRevision) !== expectedSet
        || BigInt(fresh.reviewRevision) !== BigInt(snapshot.reviewRevision) + 1n) {
        throw new StaleMapping();
      }
      if (change.kind === 'decision' && change.value.decision === 'REVOKE' && fresh.status !== 'REVOKED') {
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
      const message = t.readBack(fresh.setRevision, fresh.reviewRevision);
      notify(message);
      report(fresh, message, cut);
      if (change.kind === 'decision') await refresh();
    } catch (error) {
      if (signal.aborted) return;
      let message = failure(error);
      if (sent && !(error instanceof ApiRequestError || error instanceof StaleMapping)) {
        const readback = await load(signal).catch(() => null);
        if (signal.aborted) return;
        if (readback) {
          const { setRevision, reviewRevision } = readback.snapshot;
          message = t.lostResponse(setRevision, reviewRevision);
        }
      }
      const rejected = error instanceof ApiRequestError && [400, 413].includes(error.status);
      const stale = conflict(error) || (sent && !rejected);
      if (stale) {
        show(undefined);
        await refresh().catch(() => undefined);
      }
      notify(message);
      report(stale ? undefined : snapshot, message);
    } finally {
      setBusy(false);
    }
  };

  return <div className="grid min-w-0 grid-cols-1 gap-4">
    <div className="text-sm text-text-muted">
      <p>{t.episodeNumber(snapshot.episodeId)}</p>
      <p>{t.encode(snapshot.videoAssetId, snapshot.attempt, snapshot.durationSeconds)}</p>
      <p>{t.revisions(snapshot.setRevision, snapshot.reviewRevision)} · {t.status[snapshot.status]}</p>
    </div>
    <p role="status">{busy ? t.saving : notice}</p>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-4" key={snapshot.reviewRevision}>
      {!editable && <p role="status">{t.requireDraft}</p>}
      {editable && row && <ImportTrack snapshot={snapshot} row={row}
        save={(change, cut) => void save(change, false, cut)} />}
      {snapshot.tracks.map(track => <details key={track.id}>
        <summary>{t.trackSize(track.label, track.byteLength)}</summary>
        <Button disabled={!editable} variant="secondary" onClick={() => void save({ kind: 'delete', id: track.id })}>
          {t.confirmDelete(track.label)}
        </Button>
      </details>)}
      {snapshot.status === 'APPROVED' && <form onSubmit={event => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason')).trim();
        if (reason) void save({ kind: 'decision', value: { decision: 'REVOKE', reason } });
      }}>
        <label>{t.revokeReason}<input required name="reason" pattern=".*\S.*" /></label>
        <Button type="submit" variant="secondary">{t.revoke}</Button>
      </form>}
      {timeline ? <Review episode={episode} editable={editable} snapshot={snapshot} timeline={timeline}
        undo={draft.undo?.delta} save={save} identity={identity} onInvalid={invalid} /> : <>
        <p role="alert">{t.blocked}</p>
        <Button variant="secondary" onClick={() => {
          show(undefined);
          notify('');
          reopen(round + 1);
        }}>{t.reload}</Button>
      </>}
    </fieldset>
  </div>;
}

// A stopped preview stays closed. Ask for a new decision read before offering withdrawal.
function Withdrawal({ episode, identity, busy, setBusy, refresh }:
  Pick<Props, 'episode' | 'busy' | 'setBusy' | 'refresh'> & { identity: AuthenticationSnapshot }) {
  const client = useApiClient();
  const [approval, setApproval] = useState<DecisionSnapshot>();
  const [message, notify] = useState('');
  const status = useRef<HTMLParagraphElement>(null);
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);

  const check = async (reason?: string) => {
    if (busy || controller.current) return;
    const run = new AbortController();
    controller.current = run;
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(25_000)]);
    setBusy(true);
    notify('');
    try {
      if (!approval || !reason) {
        const decision = await readDecision(client, identity, episode, signal);
        signal.throwIfAborted();
        if (decision.status === 'APPROVED') setApproval(decision);
        else {
          setApproval(undefined);
          notify(t.noApproval);
        }
        return;
      }
      if (!fitsReviewBody(approval, { decision: 'REVOKE', reason })) {
        notify(t.evidenceLimit);
        return;
      }
      const result = await revokeDecision(client, identity, episode, approval, reason, signal);
      signal.throwIfAborted();
      if (result.status !== 'REVOKED' || result.videoAssetId !== approval.videoAssetId
        || result.setRevision !== approval.setRevision
        || BigInt(result.reviewRevision) !== BigInt(approval.reviewRevision) + 1n) throw new StaleMapping();
      setApproval(undefined);
      notify(t.withdrawn);
      await refresh().catch(() => notify(t.withdrawn + ' ' + t.readFailed));
    } catch (error) {
      if (!run.signal.aborted) {
        setApproval(undefined);
        notify(withRequestId(conflict(error) || (error instanceof ApiRequestError && [401, 403].includes(error.status))
          ? t.conflict : t.uncertain, error));
      }
    } finally {
      controller.current = undefined;
      setBusy(false);
      if (!run.signal.aborted) status.current?.focus();
    }
  };

  return <>
    <Button variant="secondary" disabled={busy} onClick={() => void check()}>{t.checkApproval}</Button>
    <p role="status" ref={status} tabIndex={-1}>{message || (approval && t.status[approval.status])}</p>
    {approval && <form key={approval.reviewRevision} className="grid gap-3" onSubmit={event => {
      event.preventDefault();
      const reason = String(new FormData(event.currentTarget).get('reason')).trim();
      if (reason) void check(reason);
    }}>
      <p>{t.episodeNumber(approval.episodeId)} · {t.confirmAsset(approval.videoAssetId, approval.attempt)}</p>
      <p>{t.revisions(approval.setRevision, approval.reviewRevision)} · {t.status[approval.status]}</p>
      <label>{t.revokeReason}<input required name="reason" pattern=".*\S.*" disabled={busy} /></label>
      <Button type="submit" variant="secondary" disabled={busy}>{t.revoke}</Button>
    </form>}
  </>;
}

function ImportTrack({ snapshot, row, save }: {
  snapshot: Snapshot; row: Row; save: (change: Change, cut: string) => void;
}) {
  const existing = snapshot.tracks.find(track => track.forced === row.forced);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const rightsNote = String(values.get('rights')).trim();
    const cut = String(values.get('cut')).trim();
    if (rightsNote && cut) {
      save({ kind: 'upload', file: row.file, forced: row.forced, rightsNote }, cut);
    }
  };
  return <form className="grid gap-3 rounded-panel border border-line p-4" onSubmit={submit}>
    <div className="review-grid">
      <label>{t.checkedCut}<input name="cut" required pattern=".*\S.*" /></label>
      <label>{t.rights}<input name="rights" required maxLength={512} pattern=".*\S.*" /></label>
    </div>
    <Button type="submit">{t.confirmFile(!!existing, row.forced)}</Button>
  </form>;
}
