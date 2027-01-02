import { useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { formatTime, importLimit, parseImport, parseTime, validTimes, type MarkerTimes } from './times';

type Pair = { start: string; end: string };

interface Draft {
  opening: Pair;
  ending: Pair;
  chapters: { time: string; label: string }[];
}

const blank = { start: '', end: '' };

function fromTimes(data: MarkerTimes): Draft {
  const pair = (range: MarkerTimes['opening']) => range
    ? { start: formatTime(range.startMs), end: formatTime(range.endMs) } : blank;
  return {
    opening: pair(data.opening),
    ending: pair(data.ending),
    chapters: data.chapters.map(c => ({ time: formatTime(c.timeMs), label: c.label }))
  };
}

function toTimes(draft: Draft) {
  const pair = ({ start, end }: Pair) => !start.trim() && !end.trim() ? undefined :
    { startMs: parseTime(start) ?? NaN, endMs: parseTime(end) ?? NaN };
  return {
    opening: pair(draft.opening),
    ending: pair(draft.ending),
    chapters: draft.chapters.map(c => ({ label: c.label.trim(), timeMs: parseTime(c.time) ?? NaN }))
  };
}

interface Props {
  initial: MarkerTimes;
  limit: number;
  frame: number | null;
  onChange: (times: MarkerTimes | undefined) => void;
  seek: (ms: number) => void;
}

export function MarkerFields({ initial, limit, frame, onChange, seek }: Props) {
  const [draft, setDraft] = useState(() => fromTimes(initial));
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<MarkerTimes>();
  const [loading, setLoading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const times = toTimes(draft);
  const valid = validTimes(times, limit);
  const captured = frame !== null && frame >= 0 && frame < limit ? formatTime(frame) : null;
  function update(next: Draft) {
    setDraft(next);
    setPending(undefined);
    setNotice('');
    const value = toTimes(next);
    onChange(validTimes(value, limit) ? value : undefined);
  }

  async function load(file: File) {
    setLoading(true);
    setPending(undefined);
    setNotice('');
    try {
      if (file.size > importLimit) throw new RangeError();
      const bytes = await file.arrayBuffer();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      setPending(parseImport(text, limit));
    } catch {
      setNotice('Tệp không hợp lệ. Kiểm tra JSON, thứ tự chương và giới hạn 128 KiB. Mốc đang sửa được giữ nguyên.');
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function timeInput(label: string, value: string, set: (next: string) => void) {
    const time = parseTime(value);
    return <div className="grid min-w-0 gap-1">
      <label>{label}
        <input placeholder="00:00.000" className="font-mono" value={value} spellCheck={false}
          aria-invalid={time !== null && (!Number.isFinite(time) || time > limit)}
          onChange={event => set(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-1">
        <Button size="compact" variant="secondary" disabled={!captured} aria-label={'Lấy mốc đang xem cho ' + label}
          onClick={() => captured && set(captured)}>Lấy mốc đang xem</Button>
        <Button size="compact" variant="ghost" aria-label={'Tua đến ' + label}
          disabled={time === null || !Number.isFinite(time) || time > limit}
          onClick={() => time !== null && seek(time)}>Tua đến</Button>
      </div>
    </div>;
  }

  return <fieldset className="grid min-w-0 gap-4" disabled={loading}>
    <legend className="mb-2 text-lg font-semibold">Chỉnh mốc nháp</legend>
    <p className="text-sm text-text-muted">Nhập phút:giây.mili giây. Bỏ trống cả hai ô nếu không có đoạn bỏ qua.</p>
    <p>{captured ? 'Khung đang xem · ' + captured : 'Chưa có thời điểm khung hình. Nhập tay và xem lại từng mốc.'}</p>
    {(['opening', 'ending'] as const).map(key => {
      const range = draft[key];
      const name = key === 'opening' ? 'mở đầu' : 'kết phim';
      const value = times[key];
      const bounds = value && !validTimes({ [key]: value, chapters: [] }, limit);
      const overlap = key === 'ending' && value && times.opening && times.opening.endMs > value.startMs;
      const set = (change: Partial<Pair>) => update({ ...draft, [key]: { ...range, ...change } });
      return <fieldset key={key} className="grid min-w-0 gap-2 border-t border-line pt-2">
        <legend className="pr-2 font-semibold">{key === 'opening' ? 'Mở đầu (OP)' : 'Kết phim (ED)'}</legend>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3">
          {timeInput('Bắt đầu ' + name, range.start, start => set({ start }))}
          {timeInput('Kết thúc ' + name, range.end, end => set({ end }))}
        </div>
        {bounds && <p className="text-warning">Nhập đủ hai mốc {name}. Điểm bắt đầu phải trước điểm kết thúc.
          Điểm kết thúc không quá {formatTime(limit)}.</p>}
        {overlap && <p className="text-warning">Kết phim phải bắt đầu từ khi hết phần mở đầu.</p>}
        {(range.start || range.end) && <Button variant="ghost" className="justify-self-start"
          onClick={() => set(blank)}>Bỏ vùng {name}</Button>}
      </fieldset>;
    })}
    <h4 className="font-semibold">Chương</h4>
    {draft.chapters.map((chapter, i) => {
      const invalidName = !validTimes({ chapters: [{ timeMs: 0, label: chapter.label.trim() }] }, limit);
      const time = times.chapters[i].timeMs;
      const invalidTime = !Number.isSafeInteger(time) || time >= limit
        || (i > 0 && time <= times.chapters[i - 1].timeMs);
      const change = (patch: Partial<typeof chapter>) => update({
        ...draft, chapters: draft.chapters.map((item, index) => index === i ? { ...item, ...patch } : item)
      });
      return <div className="grid min-w-0 gap-2 border-t border-line pt-3" key={i}>
        <label>Tên chương {i + 1}
          <input value={chapter.label} aria-invalid={invalidName}
            onChange={event => change({ label: event.target.value })} />
        </label>
        {invalidName && <p className="text-warning">Đặt tên chương bằng văn bản thuần, từ 1 đến 100 ký tự.</p>}
        {timeInput('Mốc chương ' + (i + 1), chapter.time, time => change({ time }))}
        {invalidTime && <p className="text-warning">Nhập thời điểm {i > 0 ? 'sau chương trước và ' : ''}
          trước {formatTime(limit)}.</p>}
        <Button variant="ghost" className="justify-self-start"
          onClick={() => update({ ...draft, chapters: draft.chapters.filter((_, j) => j !== i) })}>
          Bỏ chương {i + 1}
        </Button>
      </div>;
    })}
    <Button variant="secondary" disabled={draft.chapters.length >= 200}
      onClick={() => update({ ...draft, chapters: [...draft.chapters, { time: captured ?? '', label: '' }] })}>
      Thêm chương
    </Button>
    {!valid && <p role="alert">Kiểm tra hai biên của từng đoạn, mở đầu trước kết phim và không chồng nhau.
      Mỗi chương cần tên 1–100 ký tự và thời điểm tăng dần trước khi hết phim.</p>}
    <details>
      <summary>Nhập mốc từ tệp JSON</summary>
      <label>Tệp UTF-8, tối đa 128 KiB
        <input ref={fileRef} type="file" accept=".json,application/json" onChange={event => {
          const file = event.target.files?.[0];
          if (file) void load(file);
        }} />
      </label>
      {notice && <p role="alert">{notice}</p>}
      {pending && <Button variant="secondary" onClick={() => update(fromTimes(pending))}>
        Thay nội dung đang sửa bằng mốc từ tệp ({pending.chapters.length} chương)
      </Button>}
    </details>
    <Button variant="ghost" onClick={() => update(fromTimes({ chapters: [] }))}>Tạo nháp rỗng</Button>
  </fieldset>;
}
