import { vietnameseStrings } from '../../../strings/vi';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import type { AdminEpisode } from '../catalogAdminApi';
import { duplicate, matchFile, missingDialogue, type Row } from './matching';
import type { Snapshot } from './adminApi';
import { Editor } from './Editor';
import './vietsub.css';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  title: string;
  movieStatus?: string;
  episodes: AdminEpisode[];
  initial?: AdminEpisode;
  close: () => void;
  refresh: (reopen?: (items: AdminEpisode[]) => void) => Promise<void>;
}

export default function VietsubPanel({ title, movieStatus, episodes, initial, close, refresh }: Props) {
  const [season, setSeason] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  // A catalog refetch may invalidate a preview, but must never open another encode automatically.
  const [selected, select] = useState<{ episode: AdminEpisode; index?: number } | null>(
    initial ? { episode: initial } : null
  );
  const [busy, setBusy] = useState(false);
  const episode = selected?.episode;
  const latest = episodes.find(item => item.id === episode?.id);
  const changed = episode && (latest?.ordinal !== episode.ordinal
    || latest.currentReadyAssetId !== episode.currentReadyAssetId);
  const index = selected?.index;
  const active = index === undefined ? undefined : rows[index];
  const gaps = missingDialogue(rows, episodes);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // The shell can focus main while the panel loads. Respect focus moved to another control.
    const title = titleRef.current;
    const active = document.activeElement;
    if (active === document.body || active === title?.closest('main')) title?.focus();
  }, []);
  const add = (files: FileList) => {
    select(null);
    const extra = Array.from(files, file => matchFile(file, Number(season), episodes));
    setRows(previous => [...previous, ...extra]);
  };
  const update = (position: number, patch: Partial<Row>) => {
    setRows(previous => previous.map((row, i) => i === position ? { ...row, ...patch } : row));
  };
  const change = (position: number, patch: Partial<Row>) => {
    select(null);
    update(position, { ...patch, result: undefined, preview: undefined, cut: undefined });
  };
  const report = useCallback((preview?: Snapshot, result?: string, cut?: string) => {
    if (index === undefined) return;
    setRows(previous => previous.map((row, i) => {
      if (i !== index) return row;
      const sameCut = preview && row.preview?.videoAssetId === preview.videoAssetId
        && row.preview.attempt === preview.attempt && row.preview.ordinal === preview.ordinal;
      return { ...row, preview, result, cut: cut ?? (sameCut ? row.cut : undefined) };
    }));
  }, [index]);
  const refreshPreview = (reopen = false) => refresh(reopen ? items => {
    const current = items.find(item => item.id === episode?.id);
    if (current) select(previous => previous === selected ? { episode: current, index } : previous);
  } : undefined);
  const open = (id: string, position?: number) => {
    const target = episodes.find(item => item.id === id);
    if (!target) return;
    select({ episode: target, index: position });
    requestAnimationFrame(() => heading.current?.focus());
  };
  return <section className="vietsub grid min-w-0 grid-cols-1 gap-4">
    <div><Button variant="secondary" disabled={busy} onClick={close}>{t.back}</Button></div>
    <h1 ref={titleRef} tabIndex={-1} className="text-page font-semibold">{t.title(title)}</h1>
    {!initial && <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-3">
      <label>{t.season}
        <input type="number" min="1" max="999" value={season} onChange={event => {
          const value = event.target.value;
          setSeason(value);
          select(null);
          setRows(rows.map(row => matchFile(row.file, Number(value), episodes)));
        }} />
      </label>
      <label className="rounded-panel border border-dashed border-line p-4"
        onDragOver={event => event.preventDefault()} onDrop={event => {
          event.preventDefault();
          if (!busy) add(event.dataTransfer.files);
        }}>{t.drop}
        <input type="file" multiple accept=".srt,.vtt" onChange={event => {
          if (event.target.files) add(event.target.files);
          event.target.value = '';
        }} />
      </label>
      {!!rows.length && !!gaps.length && <p role="status">{t.missing(gaps.join(', '))}</p>}
      {rows.map((row, i) => {
        const target = episodes.find(item => item.id === row.episodeId);
        const preview = row.preview;
        const moved = preview && (target?.currentReadyAssetId !== preview.videoAssetId
          || target.ordinal !== preview.ordinal);
        const hold = duplicate(row, rows) ? t.duplicate
          : !target ? t.manual : !target.currentReadyAssetId ? t.noVideo : '';
        return <section key={i} className="grid min-w-0 grid-cols-1 gap-3 rounded-panel border border-line p-4">
          <h2 className="font-semibold">{row.file.name} · {row.hint}</h2>
          <div className="flex flex-wrap gap-3">
            <label>{t.episode}
              <select value={row.episodeId} onChange={event => change(i, { episodeId: event.target.value })}>
                <option value="">{t.pickEpisode}</option>
                {episodes.map(item => <option key={item.id} value={item.id}>
                  {item.ordinal} · {item.displayLabel} {item.name}
                </option>)}
              </select>
            </label>
            <label>{t.role}
              <select value={String(row.forced)} onChange={event => change(i, { forced: event.target.value === 'true' })}>
                <option value="false">{t.dialogue}</option>
                <option value="true">{t.signs}</option>
              </select>
            </label>
            <label>{t.replaceFile}
              <input type="file" accept=".srt,.vtt" onChange={event => {
                const file = event.target.files?.[0];
                if (file) change(i, matchFile(file, Number(season), episodes));
                event.target.value = '';
              }} />
            </label>
          </div>
          {target && <p className="text-sm">{t.mapping(title, target.ordinal, target.id)}
            <br />{t.video(target.currentReadyAssetId ?? '—')}</p>}
          {preview && !moved && <p className="text-sm">
            {t.lastPreview(preview.durationSeconds, preview.attempt)}
            <br />{t.revisions(preview.setRevision, preview.reviewRevision)}
            <br />{t.cut(row.cut)}
          </p>}
          <p role="status">{hold || (moved ? t.moved
            : row.result || (preview ? t.previewed : t.unconfirmed))}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!!hold} onClick={() => open(row.episodeId, i)}>{t.preview}</Button>
            <Button variant="secondary" onClick={() => {
              select(null);
              setRows(rows.filter(item => item !== row));
            }}>{t.removeRow}</Button>
          </div>
        </section>;
      })}
    </fieldset>}
    {changed && <div>
      <p role="alert">{t.remap}</p>
      {latest?.currentReadyAssetId && <Button disabled={busy} onClick={() => open(latest.id, index)}>
        {t.reopen}
      </Button>}
    </div>}
    {episode && !changed && <div>
      <h2 tabIndex={-1} ref={heading} className="mb-3 text-xl font-semibold">
        {t.episodeNumber(episode.ordinal)} · {episode.name} {active?.file.name}
      </h2>
      <Editor key={`${episode.id}:${episode.ordinal}:${episode.currentReadyAssetId}:${index}`}
        episode={episode} row={active} busy={busy} setBusy={setBusy} refresh={refreshPreview}
        editable={(movieStatus ?? latest?.status) === 'DRAFT'}
        report={report} />
    </div>}
  </section>;
}
