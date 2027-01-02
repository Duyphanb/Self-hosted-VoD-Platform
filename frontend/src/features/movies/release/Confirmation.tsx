import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { useApiClient } from '../../auth/AuthContext';
import { lostAccess, ReleaseApi, type Action, type Catalog, type Outcome, type Row, type Track } from './releaseApi';

const labels: Record<Outcome, string> = {
  ready: 'Đủ điều kiện', blocked: 'Bị chặn', unchanged: 'Không đổi', unsent: 'Chưa gửi',
  sending: 'Đang gửi', done: 'Thành công', failed: 'Thất bại', unknown: 'Chưa xác định'
};

const markerEffects = {
  KEEP: 'Giữ nguyên mốc của bản đích.',
  DROP: 'Gỡ mốc kế thừa, giữ mốc riêng nếu có.',
  COPY: 'Dùng mốc đã xác nhận của bản đang chọn.'
};

const effects = {
  KEEP: 'Giữ bộ phụ đề của bản đích.',
  DROP: 'Gỡ phụ đề kế thừa. Cần duyệt lại trước khi công khai.',
  COPY: 'Chuyển phụ đề từ bản đang chọn. Cần duyệt lại trước khi công khai.'
};

function Tracks({ label, tracks }: { label: string; tracks: Track[] }) {
  return <div className="rounded-panel border border-line p-3">
    <strong>{label}</strong>
    {!tracks.length && <p>Không có phụ đề rời</p>}
    {tracks.map(track => <p key={track.rightsRootId + track.forced}>
      {track.label} · {track.forced ? 'Chữ trên hình' : 'Thoại'} · {track.origin === 'OWN' ? 'Riêng' : 'Kế thừa'}
      {!track.available && ' · Đã chặn tải'}
      <span className="block text-xs text-text-muted">Nguồn quyền · {track.rightsRootId}</span>
    </p>)}
  </div>;
}

function Impact({ row }: { row: Row }) {
  const { activation: plan, publication, action } = row;
  if (action.kind === 'convert') return <p>Tập 1 sẽ trở thành tập nội bộ của phim lẻ. Tựa vẫn là nháp.
    Giữ nguyên video, Vietsub và tiến độ. Bỏ số tập dự kiến, không tạo mốc phát hành.</p>;
  if (plan) {
    const c = plan.confirmation;
    return <div className="grid gap-2">
      <p>Bản đích · {c.target.videoAssetId} · lần mã hóa {c.target.attempt}</p>
      <p>{c.expectedVisibility === 'PUBLIC' ? 'Người xem sẽ chuyển sang bản này.' : 'Chưa mở cho người xem.'}
        {' '}{plan.resumeKept ? 'Cùng bản cắt, giữ tiến độ.' : 'Bản cắt mới, bắt đầu lại từ đầu.'}</p>
      <p>{effects[c.expectedEffect]} {plan.targetMode === 'HARD' ? 'Chữ trong hình.' : ''}
        {plan.reviewStatus === 'APPROVED' ? ' Đã duyệt bản đích.' : ' Bản đích chưa được duyệt.'}</p>
      <p>{markerEffects[c.expectedMarkerEffect]} Phiên bản mốc đích · {c.target.markerRevision}</p>
      {plan.hardCleanupRequired && <p className="text-amber-200">Gỡ phụ đề rời đang bị chặn để tránh chồng chữ.</p>}
      {(!!plan.before.length || !!plan.after.length) && <div className="grid gap-2 md:grid-cols-2">
        <Tracks label="Trước khi chọn" tracks={plan.before} /><Tracks label="Sau khi chọn" tracks={plan.after} />
      </div>}
    </div>;
  }
  if (!publication) return null;
  return <div>
    {publication.scope === 'TITLE' && <p>Công khai tựa với {publication.episodes.length} tập đã đăng.
      Các tập nháp vẫn được giữ riêng.</p>}
    {publication.episodes.map(ep => <p key={ep.episodeId}>
      Tập {ep.ordinal} · {ep.activeVideoAssetId ?? 'Chưa chọn bản phát'} · {ep.eligible ? 'Đã duyệt' : 'Chưa đủ điều kiện'}
      {ep.mode === 'HARD' && ' · Chữ trong hình'}
    </p>)}
  </div>;
}

type Stage = 'reading' | 'confirm' | 'sending' | 'results' | 'denied' | 'error';

interface Props {
  catalog: Catalog;
  actions: Action[];
  refresh: () => Promise<void>;
  close: () => void;
  choose?: (id: string, assetId: string) => void;
  lock: (busy: boolean) => void;
}

export default function Confirmation({ catalog, actions, refresh, close, choose, lock }: Props) {
  const client = useApiClient();
  const [initial] = useState(() => ({ catalog, actions, auth: client.getAuthenticationSnapshot() }));
  const api = useRef<ReleaseApi>();
  const [rows, setRows] = useState<Row[]>([]);
  const [stage, setStage] = useState<Stage>(initial.auth ? 'reading' : 'denied');
  const [note, setNote] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const running = useRef(false);
  const ready = rows.filter(row => row.outcome === 'ready').length;
  const busy = stage === 'reading' || stage === 'sending';
  const kind = initial.actions[0].kind;

  useEffect(() => {
    const run = new AbortController();
    const auth = initial.auth;
    if (!auth) return;
    const service = new ReleaseApi(client, auth, run.signal);
    api.current = service;
    const read = async () => {
      const result: Row[] = [];
      for (const action of initial.actions) {
        service.check();
        result.push(await service.prepare(initial.catalog, action));
      }
      service.check();
      setRows(result);
      setStage('confirm');
    };
    void read().catch(error => {
      if (!run.signal.aborted) setStage(lostAccess(error) ? 'denied' : 'error');
    });
    return () => {
      run.abort();
      api.current = undefined;
    };
  }, [client, initial]);

  useEffect(() => {
    lock(busy);
    if (stage !== 'sending') heading.current?.focus();
    return () => lock(false);
  }, [busy, lock, stage]);

  const confirm = async () => {
    const service = api.current;
    if (!service || stage !== 'confirm' || !ready || running.current) return;
    running.current = true;
    setStage('sending');
    try {
      await service.execute(initial.catalog, rows, setRows);
      service.check();
      try {
        await refresh();
      } catch (error) {
        if (lostAccess(error)) throw error;
        setNote('Chưa tải lại được danh sách. Hãy đối chiếu trạng thái trước khi thao tác tiếp.');
      }
      service.check();
      setStage('results');
    } catch (error) {
      if (api.current !== service) return;
      setRows([]);
      setStage(lostAccess(error) ? 'denied' : 'error');
    }
  };

  return <section className="admin-block grid min-w-0 gap-4 [overflow-wrap:anywhere]">
    <h3 tabIndex={-1} ref={heading} className="text-xl font-semibold">
      {stage === 'results' ? 'Kết quả' : 'Xác nhận'} · {kind === 'activate' ? 'Chọn bản phát'
        : kind === 'publish' ? 'Công khai' : 'Chuyển thành phim lẻ'}
    </h3>
    {stage === 'reading' && <p role="status">Đang kiểm tra {initial.actions.length} mục…</p>}
    {stage === 'error' && <p role="alert">Không kiểm tra được dữ liệu. Đã dừng, hãy tải lại.</p>}
    {stage === 'denied' && <p role="alert">Phiên hoặc quyền đã thay đổi. Đã dừng và ẩn kết quả.</p>}
    {!!rows.length && <>
      <p role="status">{Object.entries(labels).map(([key, label]) => {
        const count = rows.filter(row => row.outcome === key).length;
        return count ? label + ' ' + count : null;
      }).filter(Boolean).join(' · ')}</p>
      {rows.length > 1 && <p className="text-sm text-text-muted">Mỗi tập được xử lý riêng theo thứ tự.
        Kết quả đã ghi được giữ lại nếu lô dừng.</p>}
      {rows.map(row => {
        const ep = row.action.episode;
        return <div key={ep?.id ?? 'title'} className="grid gap-2 border-t border-line pt-3">
          <strong>{ep ? 'Tập ' + ep.ordinal + (ep.name ? ' · ' + ep.name : '') : initial.catalog.title.title}
            {' · '}{labels[row.outcome]}</strong>
          {stage === 'confirm' && <Impact row={row} />}
          {row.message && <p className="text-amber-200">{row.message}</p>}
          {row.requestId && <p>Mã yêu cầu · {row.requestId}</p>}
          {row.observed && <p>{row.observed}</p>}
          {choose && ep && stage === 'confirm' && row.outcome === 'blocked' && (row.candidates?.length ?? 0) > 1 &&
            <div className="flex flex-wrap gap-2">{row.candidates?.map(candidate =>
              <Button key={candidate.id} variant="secondary" onClick={() => choose(ep.id, candidate.id)}>
                {candidate.createdAt.slice(0, 10)} · {candidate.id}
              </Button>)}</div>}
        </div>;
      })}
    </>}
    {note && <p role="alert">{note}</p>}
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={close}>{stage === 'results' ? 'Đóng kết quả' : 'Quay lại'}</Button>
      {stage === 'confirm' && ready > 0 && <Button onClick={() => void confirm()}>
        {kind === 'activate' ? 'Xác nhận chọn' : kind === 'publish' ? 'Xác nhận công khai' : 'Xác nhận chuyển'}
        {initial.actions.length > 1 && ' · ' + ready}
      </Button>}
    </div>
  </section>;
}
