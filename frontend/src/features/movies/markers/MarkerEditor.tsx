import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import { useApiClient } from '../../auth/AuthContext';
import type { AdminEpisode } from '../catalogAdminApi';
import { lostAccess } from '../release/releaseApi';
import type { Snapshot } from '../vietsub/adminApi';
import { MarkerApi, timing, type MarkerState, type Status, type Write } from './markerApi';
import { MarkerCopy } from './MarkerCopy';
import { MarkerFields } from './MarkerFields';
import { MarkerSummary } from './MarkerSummary';
import { observePresentedFrame } from './presentedFrame';
import { formatTime, type MarkerTimes } from './times';

const reasons: Record<Status, string> = {
  FOUND: 'Chương gợi ý từ nguồn', NONE: 'Nguồn không có chương.', LIMIT: 'Dữ liệu chương vượt giới hạn.',
  INVALID: 'Dữ liệu chương không hợp lệ.', UNAVAILABLE: 'Không thể đọc chương khi mã hóa.',
  TIMEOUT: 'Đã hết thời gian đọc chương.', UNMAPPED: 'Chưa xác minh được mốc trên bản phát.'
};

interface Props {
  identity: AuthenticationSnapshot;
  snapshot: Snapshot;
  episodes: AdminEpisode[];
  media: React.RefObject<HTMLVideoElement>;
  onSeek: (ms: number) => void;
  onDirty?: (dirty: boolean) => void;
  setBusy: (busy: boolean) => void;
  onInvalid: (error?: unknown) => void;
}

function Details({ state }: { state: MarkerState }) {
  const candidates = state.chapterCandidates;
  const tracks = state.sourceStreams.filter(s => s.type === 'SUBTITLE');
  return <div className="grid min-w-0 gap-2 rounded-panel border border-line p-3 text-sm">
    <p>{state.active ? 'Bản đang chọn' : 'Bản chưa chọn'} · Lần mã hóa {state.attempt}
      {' · '}Thế hệ {state.activationGeneration} · Phiên bản mốc {state.revision}</p>
    <p>Bản video · {state.videoAssetId}</p>
    <p>Bản cắt · {state.timelineId ?? 'Chưa gán'}</p>
    <p>Tựa · {state.titleId} · Tập · {state.episodeId}</p>
    <strong>{state.confirmed ? 'Đã xác nhận · ' + state.confirmedRevision : 'Chưa có mốc đã xác nhận'}
      {state.origin === 'CARRIED' && ' · Kế thừa'}</strong>
    {state.confirmed && <MarkerSummary data={state.confirmed} />}
    {state.draft && <><strong>Nháp đã lưu</strong><MarkerSummary data={state.draft} /></>}
    <details>
      <summary>Nguồn của lần mã hóa {state.attempt}</summary>
      <p>{candidates ? reasons[candidates.status] : 'Bản này chưa thu thập dữ liệu chương.'}</p>
      {candidates?.status === 'FOUND' && <MarkerSummary data={{ chapters: candidates.chapters }} />}
      {!tracks.length && <p>Không có luồng phụ đề trong danh sách nguồn.</p>}
      {tracks.map(track => <p key={track.index}>Luồng {track.index} · {track.codec ?? 'Không rõ định dạng'}
        {' · '}{track.language ?? 'Chưa rõ ngôn ngữ'} · {track.outcome === 'PRESERVED'
          ? 'Đã giữ riêng' : 'Đã loại'} · {track.reason === 'TEXT_SUBTITLE'
          ? 'Phụ đề văn bản, chưa trích nội dung' : track.reason ?? 'Không thể nhập ở đây'}</p>)}
    </details>
  </div>;
}

export function MarkerEditor({ snapshot, identity, media, episodes, onDirty, onInvalid, setBusy, onSeek }: Props) {
  const client = useApiClient();
  const [context, show] = useState<{ state: MarkerState; api: MarkerApi }>();
  const [frame, setFrame] = useState<number | null>(null);
  const [working, change] = useState<MarkerTimes>();
  const [initial, initialize] = useState<MarkerTimes>({ chapters: [] });
  const [dirty, mark] = useState(false);
  const [reset, bump] = useState(0);
  const [notice, notify] = useState('');
  const [decision, ask] = useState<'confirm' | 'discard' | 'reload'>();
  const [retry, reload] = useState(0);
  const [reviewed, attest] = useState(false);
  const controller = useRef<AbortController>();
  const writing = useRef(false);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    const api = new MarkerApi(client, identity, abort.signal);
    api.read(snapshot).then(state => {
      if (abort.signal.aborted) return;
      show({ state, api });
      initialize(timing(state.draft ?? state.confirmed ?? { chapters: [] }));
      notify('');
    }).catch(error => {
      if (abort.signal.aborted) return;
      if (lostAccess(error)) onInvalid(error);
      else notify('Chưa đọc được mốc của đúng bản xem thử. Kiểm tra lại bản phát.');
    });
    return () => abort.abort();
  }, [client, identity, snapshot, retry, onInvalid]);

  useEffect(() => {
    if (media.current) return observePresentedFrame(media.current, setFrame);
  }, [media]);

  const update = (value?: MarkerTimes) => {
    change(value);
    mark(true);
    onDirty?.(true);
    attest(false);
    ask(undefined);
    notify('');
  };

  const replace = (value: MarkerTimes) => {
    update(value);
    initialize(value);
    bump(n => n + 1);
  };

  async function submit(action: Write | 'reload') {
    if (!context || writing.current) return;
    writing.current = true;
    const signal = controller.current!.signal;
    setBusy(true);
    ask(undefined);
    try {
      const { state, api } = context;
      const next = action === 'reload' ? await api.read(snapshot) : await api.edit(state, action, working);
      if (signal.aborted) return;
      show({ api, state: next });
      initialize(timing(next.draft ?? next.confirmed ?? { chapters: [] }));
      change(undefined);
      mark(false);
      onDirty?.(false);
      attest(false);
      bump(n => n + 1);
      notify({ save: 'Đã lưu nháp. Người xem vẫn dùng mốc đã xác nhận.',
        discard: 'Đã bỏ nháp. Mốc đã xác nhận được giữ nguyên.', confirm: 'Đã xác nhận mốc.',
        reload: 'Đã tải lại mốc.' }[action]);
    } catch (error) {
      if (signal.aborted) return;
      attest(false);
      if (lostAccess(error)) onInvalid(error);
      else notify('Chưa xác minh được kết quả trên đúng phiên bản. Nội dung đang sửa vẫn được giữ. '
        + 'Kiểm tra lại trước khi tải bản trên máy chủ.');
    } finally {
      writing.current = false;
      setBusy(false);
      if (!signal.aborted) status.current?.focus();
    }
  }

  if (!context) return <section className="review-card" role="status">
    {notice || 'Đang đọc mốc của bản xem thử…'}
    {notice && <Button onClick={() => {
        notify('');
        reload(n => n + 1);
      }}>Thử lại</Button>}
  </section>;
  const { state, api } = context;
  const limit = state.playableEndMs;
  const suggestions = state.chapterCandidates;
  const empty = state.draft && !state.draft.opening && !state.draft.ending && !state.draft.chapters.length;
  const edit = dirty ? working : initial;
  return <section className="review-card grid min-w-0 gap-4 [overflow-wrap:anywhere]" aria-label="Mốc và chương">
    <h3 className="text-xl font-semibold">Mốc và chương</h3>
    <Details state={state} />
    <p role="status" ref={status} tabIndex={-1}>{notice}</p>
    {limit ? <>
      <p className="font-mono">{frame === null ? 'Chưa có thời điểm khung hình' : formatTime(frame)}
        {' / '}{formatTime(limit)}</p>
      {frame === null && <p>Nhập thời gian thủ công và phát lại để kiểm tra. Chỉ lấy mốc khi có khung hình.</p>}
      {suggestions?.status === 'FOUND' && <Button variant="secondary" disabled={!edit}
        onClick={() => edit && replace({ ...edit, chapters: suggestions.chapters })}>
        Thay danh sách đang sửa bằng {suggestions.chapters.length} chương gợi ý
      </Button>}
      <MarkerFields key={reset} initial={initial} frame={frame} limit={limit} onChange={update}
        seek={ms => {
          if (media.current && media.current.readyState >= 1) {
            setFrame(null);
            onSeek(ms);
          }
        }} />
      {dirty && <p>Thay đổi chưa lưu</p>}
      <Button disabled={!dirty || !working} onClick={() => void submit('save')}>Lưu nháp mốc</Button>
      {state.draft && !dirty && <>
        <label><input type="checkbox" checked={reviewed} onChange={event => {
          attest(event.target.checked);
          ask(undefined);
        }} /> {empty ? 'Mình muốn bỏ toàn bộ mốc đã xác nhận.' : 'Mình đã phát lại và kiểm tra các mốc.'}</label>
        <Button disabled={!reviewed} onClick={() => ask('confirm')}>Xác nhận nháp mốc</Button>
      </>}
    </> : <p role="alert">Chưa xác minh được thời lượng HLS. Tạm khóa chỉnh sửa và xác nhận mốc.</p>}
    <div className="flex flex-wrap gap-2">
      {state.draft && !dirty && <Button variant="secondary" onClick={() => ask('discard')}>Bỏ nháp đã lưu</Button>}
      <Button variant="ghost" onClick={() => dirty ? ask('reload') : void submit('reload')}>Tải lại mốc</Button>
    </div>
    {decision && <div className="grid gap-2 rounded-panel border border-line p-3" role="group"
      aria-label="Kiểm tra thay đổi mốc">
      <p>{decision === 'reload' ? 'Bỏ thay đổi chưa lưu và tải bản trên máy chủ?'
        : decision === 'discard' ? 'Bỏ nháp này và giữ mốc đã xác nhận?'
          : empty ? 'Xóa mốc điều hướng khỏi bản này?' : 'Dùng toàn bộ mốc trong nháp này?'}</p>
      {decision === 'confirm' && state.active && <p>Thay đổi có hiệu lực ngay trên bản đang chọn.</p>}
      <Button variant="secondary" onClick={() => ask(undefined)}>Quay lại</Button>
      <Button onClick={() => void submit(decision)}>Đồng ý</Button>
    </div>}
    {state.confirmed && !dirty && <MarkerCopy key={reset} api={api} state={state} episodes={episodes}
      setBusy={setBusy} onInvalid={onInvalid} />}
  </section>;
}
