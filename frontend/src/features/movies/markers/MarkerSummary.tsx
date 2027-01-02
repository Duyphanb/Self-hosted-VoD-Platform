import { formatTime, type MarkerTimes } from './times';

export function MarkerSummary({ data }: { data: MarkerTimes }) {
  return <div className="grid gap-1 text-sm">
    {!data.opening && !data.ending && !data.chapters.length && <p>Bộ rỗng · Không có mốc</p>}
    {data.opening && <p>Mở đầu · {formatTime(data.opening.startMs)} – {formatTime(data.opening.endMs)}</p>}
    {data.ending && <p>Kết phim · {formatTime(data.ending.startMs)} – {formatTime(data.ending.endMs)}</p>}
    {!!data.chapters.length && <details>
      <summary>{data.chapters.length} chương</summary>
      <ol>{data.chapters.map(c => <li key={c.timeMs}>
        <span className="font-mono">{formatTime(c.timeMs)}</span> · {c.label}
      </li>)}</ol>
    </details>}
  </div>;
}
