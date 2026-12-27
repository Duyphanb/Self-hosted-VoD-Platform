import { errorSummary } from '../../../lib/api/errorDetails';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/Button';
import { ApiRequestError } from '../../../lib/api/client';
import { useApiClient, useAuth } from '../../auth/AuthContext';
import { inspectFile, InvalidSubtitleError, type SubtitleCue } from '../../player/subtitleCues';
import type { AdminEpisode } from '../catalogAdminApi';
import { conflict, fitsReviewBody, readSnapshot, readTimeline, StaleMapping, unchanged, writeChange,
  type Change, type Snapshot, type Timeline } from './adminApi';
import type { Row } from './matching';
import { Review } from './Review';
import { sameTimeline, shift } from './timing';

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

const reviewTooLarge = 'Bằng chứng vượt 1 MiB. Hãy rút gọn ghi chú trước khi lưu. Các mốc đã được giữ lại.';

function withRequestId(message: string, error: unknown) {
  const requestId = error instanceof ApiRequestError ? error.apiError?.requestId : null;
  return errorSummary({ message, requestId: requestId ?? null });
}

function failure(error: unknown) {
  return withRequestId(failureMessage(error), error);
}

function failureMessage(error: unknown) {
  if (error instanceof ApiRequestError && error.status === 413) return 'Nội dung vượt giới hạn. Hãy rút gọn và thử lại.';
  const number = error instanceof InvalidSubtitleError ? error.cueNumber
    : error instanceof ApiRequestError && /^file\.cue\.\d+$/.test(error.apiError?.message ?? '')
      ? error.apiError?.message.split('.').pop() : undefined;
  if (number) return `Câu ${number} không hợp lệ. Kiểm tra thời gian, định dạng và nội dung.`;
  if (error instanceof InvalidSubtitleError) return 'Kiểm tra định dạng SRT, VTT, UTF-8 và giới hạn 1 MiB.';
  if (conflict(error)) return 'Dữ liệu đã thay đổi hoặc chưa đủ điều kiện. Mở lại và xác nhận bản mới.';
  if (error instanceof ApiRequestError && error.status === 400) return 'Kiểm tra tệp, mốc thời gian và bằng chứng.';
  return 'Chưa xác nhận được kết quả. Đọc lại dữ liệu trước khi thử lại.';
}

export function Editor({ episode, editable, row, report, refresh, busy, setBusy }: Props) {
  const client = useApiClient();
  useAuth();
  const [identity] = useState(() => client.getAuthenticationSnapshot()!);
  const [draft, show] = useState<Draft>();
  const [notice, notify] = useState('');
  const [round, reopen] = useState(0);
  const controller = useRef<AbortController>();
  const current = client.getAuthenticationSnapshot();
  const valid = !!current && !!identity && current.userId === identity.userId
    && current.generation === identity.generation;
  const invalid = useCallback((error?: unknown) => {
    controller.current?.abort();
    show(undefined);
    const message = withRequestId('Bản xem trước đã dừng. Hãy mở lại để kiểm tra quyền và bản video hiện tại.', error);
    notify(message);
    report(undefined, message);
  }, [report]);

  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await readSnapshot(client, identity, episode, signal);
    // A broken payload blocks preview and approval, but must not block withdrawal (ADR-019 D1).
    const timeline = await readTimeline(client, identity, snapshot, signal).catch(error => {
      if (signal.aborted || (error instanceof ApiRequestError && [401, 403].includes(error.status))) throw error;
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
      show(data);
      report(data.snapshot, data.timeline ? undefined : 'Chưa đọc được nội dung phụ đề.');
    }).catch(error => {
      if (run.signal.aborted) return;
      notify(failure(error));
      report(undefined, failure(error));
    });
    return () => run.abort();
  }, [load, report, round, valid]);

  if (!valid) return null;
  if (!draft) return <div className="grid gap-3">
    <p role="status">{notice || 'Đang kiểm tra bản video và phụ đề…'}</p>
    {notice && <Button disabled={busy} onClick={() => {
      notify('');
      void refresh(true).then(() => reopen(round + 1)).catch(error => {
        notify(withRequestId('Chưa đọc lại được dữ liệu.', error));
      });
    }}>Đọc lại và mở xem trước</Button>}
  </div>;

  const { snapshot, timeline } = draft;
  const save = async (change: Change, undo = false, cut?: string) => {
    const signal = controller.current!.signal;
    if (busy || signal.aborted) return;
    if (change.kind === 'decision' && !fitsReviewBody(snapshot, change.value)) {
      notify(reviewTooLarge);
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
      const message = `Đã đọc lại bộ ${fresh.setRevision} · lần duyệt ${fresh.reviewRevision}.`;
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
          message = `Mất phản hồi. Đã đọc lại bộ ${setRevision} · lần duyệt ${reviewRevision}. Kiểm tra trước khi thử lại.`;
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
      <p>Tập {snapshot.episodeId}</p>
      <p>Video {snapshot.videoAssetId} · lần mã hóa {snapshot.attempt} · {snapshot.durationSeconds} giây</p>
      <p>Bộ {snapshot.setRevision} · lần duyệt {snapshot.reviewRevision} · {{
        APPROVED: 'Đã duyệt', REVOKED: 'Đã thu hồi', PENDING: 'Chờ duyệt'
      }[snapshot.status]}</p>
    </div>
    <p role="status">{busy ? 'Đang xác minh và lưu…' : notice}</p>
    <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-4" key={snapshot.reviewRevision}>
      {!editable && <p role="status">Chuyển phim hoặc tập về bản nháp trước khi chỉnh sửa hay duyệt.</p>}
      {editable && row && <ImportTrack snapshot={snapshot} row={row}
        save={(change, cut) => void save(change, false, cut)} />}
      {snapshot.tracks.map(track => <details key={track.id}>
        <summary>{track.label} · {track.byteLength} byte</summary>
        <Button disabled={!editable} variant="secondary" onClick={() => void save({ kind: 'delete', id: track.id })}>
          Xác nhận xóa {track.label}
        </Button>
      </details>)}
      {snapshot.status === 'APPROVED' && <form onSubmit={event => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get('reason')).trim();
        if (reason) void save({ kind: 'decision', value: { decision: 'REVOKE', reason } });
      }}>
        <label>Lý do thu hồi<input required name="reason" pattern=".*\S.*" /></label>
        <Button type="submit" variant="secondary">Xác nhận thu hồi và ngừng phát hành</Button>
      </form>}
      {timeline ? <Review episode={episode} editable={editable} snapshot={snapshot} timeline={timeline}
        undo={draft.undo?.delta} save={save} identity={identity} onInvalid={invalid} /> : <>
        <p role="alert">Chưa đọc được nội dung phụ đề. Đã dừng xem trước và duyệt.</p>
        <Button variant="secondary" onClick={() => {
          show(undefined);
          notify('');
          reopen(round + 1);
        }}>Đọc lại phụ đề</Button>
      </>}
    </fieldset>
  </div>;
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
      <label>Bản dựng đã đối chiếu<input name="cut" required pattern=".*\S.*" /></label>
      <label>Nguồn và quyền sử dụng<input name="rights" required maxLength={512} pattern=".*\S.*" /></label>
    </div>
    <Button type="submit">Xác nhận {existing ? 'thay' : 'thêm'} {row.forced ? 'chữ trên hình' : 'lời thoại'}</Button>
  </form>;
}
