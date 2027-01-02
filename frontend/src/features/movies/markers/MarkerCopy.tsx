import { useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import type { AdminEpisode } from '../catalogAdminApi';
import { lostAccess, type Asset } from '../release/releaseApi';
import type { MarkerApi, MarkerState, Plan } from './markerApi';
import { MarkerSummary } from './MarkerSummary';

interface Props {
  api: MarkerApi;
  state: MarkerState;
  episodes: AdminEpisode[];
  onInvalid: (error: unknown) => void;
  setBusy: (busy: boolean) => void;
}

interface Row {
  episode: AdminEpisode;
  asset: Asset;
  offset: string;
  plan?: Plan;
  note?: string;
  done?: boolean;
}

function offset(text: string) {
  return /^[+-]?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : NaN;
}

export function MarkerCopy({ api, state, episodes, onInvalid, setBusy }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [message, announce] = useState('');
  const [episodeId, select] = useState('');
  const [assets, show] = useState<Asset[]>([]);
  const busy = useRef(false);
  const target = episodes.find(ep => ep.id === episodeId);
  const update = (asset: Asset, change: Partial<Row>) => setRows(previous =>
    previous.map(row => row.asset.id === asset.id ? { ...row, ...change } : row));

  async function run(action: 'find' | 'plan' | 'send') {
    if (busy.current) return;
    busy.current = true;
    setBusy(true);
    announce('');
    try {
      if (action === 'find' && target) {
        show([]);
        const ready = (await api.inventory(target)).filter(asset =>
          !asset.retired && asset.status === 'READY' && asset.id !== state.videoAssetId);
        show(ready);
        if (!ready.length) announce('Tập này chưa có bản đích sẵn sàng.');
        return;
      }
      for (const row of rows) {
        if (row.done || (action === 'send' && !row.plan)) continue;
        try {
          if (action === 'plan') {
            const plan = await api.plan(state, row.episode, row.asset.id, offset(row.offset));
            update(row.asset, { plan, note: 'Có thể tạo nháp' });
          } else if (row.plan) {
            const saved = await api.copy(row.plan);
            update(row.asset, { done: true, note: 'Đã tạo nháp · phiên bản ' + saved.revision });
          }
        } catch (error) {
          if (lostAccess(error)) throw error;
          update(row.asset, { plan: undefined, note: action === 'plan'
            ? 'Kiểm tra độ lệch, thời lượng và mốc riêng hoặc nháp ở đích.'
            : 'Chưa xác nhận kết quả. Kiểm tra nháp ở đích trước khi lập lại kế hoạch.' });
        }
      }
      announce(action === 'send' ? 'Đã xử lý các dòng đã xem trước.' : 'Xem kết quả ở từng dòng trước khi tạo nháp.');
    } catch (error) {
      if (lostAccess(error)) onInvalid(error);
      else announce('Chưa đọc được các bản đích. Hãy thử lại.');
    } finally {
      setBusy(false);
      busy.current = false;
    }
  }

  return <details>
    <summary>Sao chép mốc đã xác nhận</summary>
    <div className="grid min-w-0 gap-3 pt-3">
      <p>Chọn tối đa 50 bản trong cùng tựa hoặc phần. Mỗi bản sẽ có một nháp riêng cần xem lại.</p>
      <label>Tập đích
        <select value={episodeId} onChange={event => {
          select(event.target.value);
          show([]);
          announce('');
        }}>
          <option value="">Chọn tập</option>
          {episodes.map(ep => <option key={ep.id} value={ep.id}>
            Tập {ep.ordinal}{ep.name ? ' · ' + ep.name : ''}
          </option>)}
        </select>
      </label>
      <Button variant="secondary" disabled={!target} onClick={() => void run('find')}>Tìm bản đích</Button>
      {target && assets.map(asset => <Button variant="secondary" key={asset.id}
        disabled={rows.length >= 50 || rows.some(r => r.asset.id === asset.id)}
        onClick={() => setRows([...rows, { episode: target, asset, offset: '0' }])}>
        Thêm {asset.active ? 'bản đang chọn' : 'bản có sẵn'} · {asset.id}
      </Button>)}
      {rows.map(({ asset, episode, offset: delta, note, plan, done }) =>
        <fieldset className="grid min-w-0 gap-2 border-t border-line py-2" key={asset.id}>
          <legend>Tập {episode.ordinal} · {asset.id}</legend>
          <label>Độ lệch (ms) · âm để sớm hơn, dương để muộn hơn
            <input value={delta} disabled={done} aria-invalid={!Number.isSafeInteger(offset(delta))}
              onChange={event => update(asset, { offset: event.target.value, note: undefined, plan: undefined })} />
          </label>
          {plan && <>
            <p>Lần mã hóa {plan.target.attempt} · Mốc đích phiên bản {plan.target.revision}</p>
            <MarkerSummary data={plan.preview} />
          </>}
          {note && <p>{note}</p>}
          <Button variant="ghost" onClick={() => setRows(rows.filter(r => r.asset.id !== asset.id))}>Bỏ dòng</Button>
        </fieldset>)}
      {rows.some(r => !r.done) && <Button variant="secondary" onClick={() => void run('plan')}>
        Xem trước từng bản
      </Button>}
      {rows.some(r => r.plan && !r.done) && <Button onClick={() => void run('send')}>
        Tạo nháp cho {rows.filter(r => r.plan && !r.done).length} bản đã xem trước
      </Button>}
      <p role="status">{message}</p>
    </div>
  </details>;
}
