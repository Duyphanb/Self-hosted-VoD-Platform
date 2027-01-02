import { vietnameseStrings } from '../../../strings/vi';
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_DataRouterContext } from 'react-router-dom';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import { Dialog } from '../../../components/Dialog';
import { UnsavedMovieChanges } from '../components/UnsavedMovieChanges';
import { Button } from '../../../components/Button';
import type { AdminEpisode } from '../catalogAdminApi';
import { duplicate, matchFile, missingDialogue, type Row } from './matching';
import type { Snapshot } from './adminApi';
import { Editor } from './Editor';
import './vietsub.css';

const t = vietnameseStrings.vietsubAdmin;

type Mode = 'preview' | 'review' | 'markers';

function routeKey({ pathname, search }: { pathname: string; search: string }) {
  return pathname + '/' + (new URLSearchParams(search).get('episode') ?? '');
}

interface Props {
  versions?: {
    current: string;
    episodes?: AdminEpisode[];
    retired?: boolean;
    options: { id: string; name: string; summary: string; active: boolean }[];
    switchTo: (id: string) => void;
  };
  titleCode?: string;
  releaseYear?: number | null;
  mode?: Mode;
  onModeChange?: (mode: Mode) => void;
  title: string;
  movieStatus?: string;
  episodes: AdminEpisode[];
  initial?: AdminEpisode;
  close: () => void;
  refresh: (reopen?: (items: AdminEpisode[]) => void) => Promise<void>;
}

export default function VietsubPanel({
  title, titleCode, releaseYear, movieStatus, episodes, initial, close, refresh, mode, onModeChange, versions
}: Props) {
  const router = useContext(UNSAFE_DataRouterContext);
  const allowNavigation = useRef(false);
  const [localMode, setLocalMode] = useState<Mode>(initial ? 'preview' : 'review');
  const activeMode = mode ?? localMode;
  const [dirty, setDirty] = useState(false);
  const [exit, setExit] = useState<'row' | 'panel'>();
  const dialog = useRef<HTMLDivElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const batchHeading = useRef<HTMLHeadingElement>(null);
  const [season, setSeason] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  // A catalog refetch may invalidate a preview, but must never open another encode automatically.
  const [selected, select] = useState<{ episode: AdminEpisode; index?: number } | null>(
    initial ? { episode: initial } : null
  );
  const [busy, setBusy] = useState(false);
  const unsaved = dirty || rows.length > 0;
  const episode = selected?.episode;
  const latest = episodes.find(item => item.id === episode?.id);
  const changed = episode && (latest?.ordinal !== episode.ordinal
    || latest.currentReadyAssetId !== episode.currentReadyAssetId
    || latest.activationGeneration !== episode.activationGeneration);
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
    setDirty(false);
    select({ episode: target, index: position });
    requestAnimationFrame(() => heading.current?.focus());
  };
  const prompt = exit && <Dialog portal labelledBy="vietsub-exit" describedBy="vietsub-discard" dialogRef={dialog}
      initialFocusRef={stay} onEscape={() => setExit(undefined)}>
      <h2 id="vietsub-exit" className="text-lg font-semibold">{copy.unsaved}</h2>
      <p id="vietsub-discard" className="my-4">{copy.discardHint}</p>
      <div className="flex flex-wrap gap-3">
        <Button ref={stay} variant="secondary" onClick={() => setExit(undefined)}>
          {vietnameseStrings.catalog.keepEditing}
        </Button>
        <Button variant="danger" disabled={busy} onClick={() => {
          setExit(undefined);
          if (exit === 'row') {
            select(null);
            setDirty(false);
            requestAnimationFrame(() => batchHeading.current?.focus());
          } else {
            allowNavigation.current = true;
            close();
          }
        }}>{vietnameseStrings.catalog.discard}</Button>
      </div>
    </Dialog>;
  return <section className="vietsub grid min-w-0 grid-cols-1 gap-4">
    {router ? <UnsavedMovieChanges dirty={unsaved} pending={busy} routeKey={routeKey}
      allowNavigation={allowNavigation} onStay={() => setExit(undefined)}>
      {prompt}
    </UnsavedMovieChanges> : prompt}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 ref={titleRef} tabIndex={-1} className="text-page font-semibold">{titleCode ? title : t.title(title)}</h1>
        {titleCode && <p className="text-sm text-text-muted">
          {[releaseYear, copy.metadata(titleCode)].filter(Boolean).join(' · ')}
        </p>}
      </div>
      <Button variant="secondary" disabled={busy} onClick={() => unsaved ? setExit('panel') : close()}>
        {versions ? 'Phiên bản của tập' : t.back}
      </Button>
    </div>
    {!initial && <h2 ref={batchHeading} tabIndex={-1} className="text-xl font-semibold">{copy.batch}</h2>}
    {!initial && dirty && <div>
      <p>{copy.protectBatch}</p>
      <Button variant="secondary" disabled={busy} onClick={() => setExit('row')}>{copy.leaveRow}</Button>
    </div>}
    {!initial && <fieldset disabled={busy || dirty} className="grid min-w-0 grid-cols-1 gap-3">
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
          if (!busy && !dirty) add(event.dataTransfer.files);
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
    {episode && !changed && <div className="grid min-w-0 grid-cols-1 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 tabIndex={-1} ref={heading} className="min-w-0 text-xl font-semibold">
          {[t.episodeNumber(episode.ordinal),
            episode.displayLabel === String(episode.ordinal) ? null : episode.displayLabel,
            episode.name || (versions ? undefined : copy.noName), active?.file.name,
            versions?.options.find(item => item.id === versions.current)?.name]
            .filter(Boolean).join(' · ')}
        </h2>
        {!versions?.retired && <div className="mode-switch" role="group" aria-label={copy.mode}>
          {(['preview', 'review', ...(versions?.episodes ? ['markers' as const] : [])] as const).map(option =>
            <Button variant={activeMode === option ? 'primary' : 'ghost'} key={option}
              aria-pressed={activeMode === option}
              disabled={busy || (dirty && (activeMode === 'markers' || option === 'markers'))} onClick={() => {
                if (activeMode === option) return;
                setLocalMode(option);
                onModeChange?.(option);
              }}>{option === 'markers' ? 'Mốc và chương' : copy[option]}</Button>)}
        </div>}
      </div>
      {versions && !versions.retired && <p className="rounded-panel border border-accent/50 bg-accent/5 p-3">
        Xem thử riêng · Không ghi lịch sử, không tự duyệt hoặc công khai
      </p>}
      <div className={versions && activeMode === 'preview'
        ? 'grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(14rem,1fr)]' : 'min-w-0'}>
      <Editor key={`${episode.id}:${episode.ordinal}:${episode.currentReadyAssetId}:${index}`}
        managementOnly={versions?.retired} episode={episode} row={active}
        busy={busy} setBusy={setBusy} refresh={refreshPreview}
        editable={(movieStatus ?? latest?.status) === 'DRAFT'}
        markerEpisodes={activeMode === 'markers' ? versions?.episodes : undefined}
        reviewing={activeMode === 'review'} onDirty={setDirty} report={report} />
      {versions && activeMode === 'preview' && <aside className="grid min-w-0 gap-3 rounded-panel border border-line p-4">
        <h3 className="text-lg font-semibold">So sánh phiên bản</h3>
        {versions.options.map(option => <div key={option.id} className="grid gap-1">
          <Button variant={option.id === versions.current ? 'primary' : 'secondary'}
            disabled={busy || unsaved || option.id === versions.current} aria-pressed={option.id === versions.current}
            onClick={() => versions.switchTo(option.id)}>Xem {option.name}{option.active && ' · Đã chọn'}</Button>
          <p className="text-sm text-text-muted">{option.summary}</p>
        </div>)}
        {unsaved && <p>Hãy xử lý thay đổi chưa lưu trước khi chuyển bản.</p>}
      </aside>}
      </div>
    </div>}
  </section>;
}
