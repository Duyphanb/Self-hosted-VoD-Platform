import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import { vietnameseStrings } from '../../../strings/vi';
import { vietsubReview as copy } from '../../../strings/vietsubReview';
import { mediaTimeMs, plainText } from '../../player/compositeCues';
import type { AdminEpisode } from '../catalogAdminApi';
import type { Change, Sample, Snapshot, Timeline } from './adminApi';
import { MarkerEditor } from '../markers/MarkerEditor';
import { Preview } from './Preview';
import { ReviewDecision, type Attestations } from './ReviewDecision';
import { SampleForm } from './SampleForm';
import { clock, cueWarnings, reviewEvidence, samplePositions, shift, withinBounds } from './timing';

const t = vietnameseStrings.vietsubAdmin;
const { anchors, boundaryNames } = t;
const empty: Attestations = { sync: '', reason: '', ai: false, covered: false };

interface Props {
  snapshot: Snapshot;
  episode: AdminEpisode;
  editable: boolean;
  reviewing?: boolean;
  markerEpisodes?: AdminEpisode[];
  setBusy?: (busy: boolean) => void;
  onDirty?: (dirty: boolean) => void;
  timeline: Timeline;
  identity: AuthenticationSnapshot;
  undo?: number;
  onInvalid: (error?: unknown) => void;
  save: (change: Change, undo?: boolean) => void;
}

type Check = Sample & { delay: number };
type SampleRange = Pick<Sample, 'startMs' | 'endMs'>;
type Selection = SampleRange & { label: string; suggestedMs: number };

export function Review({
  editable, reviewing = true, onDirty, episode, snapshot, timeline, identity, undo, save, onInvalid,
  markerEpisodes, setBusy
}: Props) {
  const media = useRef<HTMLVideoElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const sampleStatus = useRef<HTMLParagraphElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(0);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [rights, setRights] = useState('');
  const [scope, setScope] = useState('');
  const [sources, setSources] = useState<string[]>([]);
  const [cut, setCut] = useState('');
  const [offset, setOffset] = useState('0');
  const [checks, record] = useState<Record<string, Check>>({});
  const [selection, select] = useState<Selection>();
  const [omitted, setOmitted] = useState<Record<string, string>>({});
  const [embedded, setEmbedded] = useState(false);
  const [sections, setSections] = useState<Record<string, boolean>>({});
  const [boundaries, setBoundaries] = useState<Record<string, number>>({});
  const [problem, warn] = useState('');
  const [attestations, update] = useState(empty);
  const delta = Number(offset);
  const integer = /^[+-]?\d+$/.test(offset) && Number.isSafeInteger(delta);
  const shifted = useMemo(() => integer && delta !== 0 ? shift(timeline, delta) : timeline,
    [timeline, integer, delta]);
  const inRange = integer && withinBounds(shifted, Math.min(duration, snapshot.durationSeconds * 1000));
  const undoInRange = useMemo(() => undo !== undefined
    && withinBounds(shift(timeline, undo), Math.min(duration, snapshot.durationSeconds * 1000)),
    [timeline, undo, duration, snapshot.durationSeconds]);
  const noTracks = !snapshot.managed.length;
  const hard = noTracks && embedded;
  const missingDialogue = !noTracks && !timeline.dialogue.length;
  const cues = shifted.dialogue.length ? shifted.dialogue : shifted.signs;
  const positions = useMemo(() => samplePositions(cues, duration), [cues, duration]);
  const warnings = useMemo(() => !reviewing || !editable ? [] : (['dialogue', 'signs'] as const).flatMap(layer =>
    cueWarnings(shifted[layer]).map(({ index, flags, startMs, endMs }) => ({
      cue: t.cue(layer === 'dialogue', index + 1),
      label: t.cue(layer === 'dialogue', index + 1) + ' · ' + flags,
      startMs, endMs
    }))), [shifted, reviewing, editable]);

  const samples = Object.values(checks);
  const delays = samples.map(check => check.delay);
  const spread = Math.max(...delays) - Math.min(...delays);
  const excessive = delays.some(value => Math.abs(value) > 300);
  const drift = spread > 300;
  const needed = boundaryNames.filter(name => sections[name]);
  const range = (i: number) => ({
    startMs: Math.ceil(duration * i / 3), endMs: Math.ceil(duration * (i + 1) / 3)
  });
  const missing = anchors.filter((name, i) => !checks[name] || checks[name].startMs < range(i).startMs
    || checks[name].startMs >= range(i).endMs);
  for (const name of needed) {
    if (!checks[name] || boundaries[name] === undefined || checks[name].startMs < boundaries[name]) missing.push(name);
  }
  if (shifted.signs.length && !checks[t.signs]) missing.push(t.signs);
  const remaining = warnings.filter(flag => !checks[flag.label]).length;
  const prepared = !!cut.trim() && !!rights.trim() && !!sources.length && (!noTracks || embedded)
    && boundaryNames.every(name => sections[name] || (sections[name] === false && !!omitted[name]?.trim()))
    && snapshot.managed.every(track => !track.blockedReason);
  const evidence = () => {
    const result = reviewEvidence(checks, warnings);
    const warningsOnly = new Set(warnings.map(flag => flag.label));
    const names = Object.keys(checks).filter(name => !warningsOnly.has(name));
    return { ...result, checks: [
      ...(['START', 'MIDDLE', 'END'] as const).map((point, i) => ({ point, sampleIndex: names.indexOf(anchors[i]) })),
      ...(['AFTER_OP', 'AFTER_ED'] as const).map((point, i) => {
        const name = boundaryNames[i];
        return sections[name] ? { point, sampleIndex: names.indexOf(name), boundaryMs: boundaries[name] }
          : { point, notApplicableReason: omitted[name].trim() };
      })
    ] };
  };
  const verified = prepared && inRange && !selection && !drift && !missing.length && !remaining
    && (delta !== 0 || !missingDialogue) && samples.every(check => check.endMs <= duration)
    && editable && reviewing;

  useLayoutEffect(() => {
    if (selection || !opener.current) return;
    const target = opener.current;
    opener.current = null;
    target.focus();
    if (document.activeElement !== target) sampleStatus.current?.focus();
  }, [selection]);
  const go = (next: number) => {
    setStep(next);
    requestAnimationFrame(() => stepHeading.current?.focus());
  };
  const reset = () => {
    onDirty?.(true);
    record({});
    select(undefined);
    update(empty);
    warn('');
  };
  const forget = (name: string) => {
    record(current => {
      const next = { ...current };
      delete next[name];
      return next;
    });
    update(empty);
    warn('');
  };
  const jump = (label: string, target: SampleRange, suggestedMs = target.startMs) => {
    if (selection || !inRange || target.startMs >= target.endMs) return;
    opener.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    select({ label, startMs: target.startMs, endMs: target.endMs, suggestedMs });
    warn('');
    const video = media.current!;
    video.currentTime = Math.max(0, suggestedMs - 1500) / 1000;
    const trigger = opener.current;
    void video.play().catch(() => {
      if (trigger && document.activeElement === trigger && opener.current === trigger) video.focus();
    });
  };
  const jumpAfter = (name: string, ms: number) => {
    const speech = cues.find(cue => cue.endMs > ms);
    jump(name, { startMs: Math.max(ms, speech?.startMs ?? ms), endMs: speech?.endMs ?? duration });
  };
  const setBoundary = (name: string) => {
    const video = media.current!;
    const ms = mediaTimeMs(video.currentTime);
    const opening = name === boundaryNames[0];
    const other = boundaries[boundaryNames[opening ? 1 : 0]];
    if (video.seeking || video.readyState < 2 || !Number.isFinite(ms) || ms < 0 || ms >= duration
      || (other !== undefined && (opening ? ms >= other : ms <= other))) {
      warn(copy.needBoundary);
      return;
    }
    setBoundaries(current => ({ ...current, [name]: ms }));
    forget(name);
    onDirty?.(true);
    jumpAfter(name, ms);
  };
  const seek = (ms: number) => {
    // Seek inside the first millisecond to avoid landing just before a cue in Chromium.
    media.current!.currentTime = (ms + 0.5) / 1000;
  };
  const mark = (startMs: number, delay: number, finding: string) => {
    if (!selection || !inRange || !reviewing || !editable || step !== 1 || selection.endMs > duration) return;
    const label = selection.label;
    const warning = warnings.find(flag => flag.label === label);
    const endMs = Math.min(startMs + 1000, selection.endMs);
    record({ ...checks, [label]: { startMs: warning?.startMs ?? startMs, endMs: warning?.endMs ?? endMs,
      delay, disposition: label + ' · ' + delay + ' ms · ' + finding } });
    update(empty);
    onDirty?.(true);
    select(undefined);
  };
  const edit = reviewing && editable;
  const keepDraft = edit || !!rights || !!sources.length || !!cut || Object.keys(sections).length > 0;
  return <div className={edit || markerEpisodes ? 'review-workspace' : 'preview-only'}>
    <div className="review-media">
      <Preview episode={episode} media={media} snapshot={snapshot} identity={identity} reviewing={reviewing}
        timeline={edit && inRange ? shifted : timeline}
        onTime={setTime} onDuration={setDuration} onInvalid={onInvalid} />
      {edit && inRange && delta !== 0 && <p>{copy.pendingShift(delta)}</p>}
    </div>
    {markerEpisodes && setBusy && <MarkerEditor media={media} episodes={markerEpisodes} snapshot={snapshot}
      identity={identity} onInvalid={onInvalid} setBusy={setBusy} onDirty={onDirty}
      onSeek={ms => { if (media.current) media.current.currentTime = ms / 1000; }} />}
    {keepDraft && <div hidden={!edit}>
      <div className="review-card">
        <div role="group" aria-label={copy.controls} className="review-steps">
          {copy.steps.map((name, i) => <button type="button" key={name}
            aria-current={step === i ? 'step' : undefined}
            disabled={!!selection || (i === 1 && !prepared) || (i === 2 && !verified)}
            onClick={() => go(i)}>{i + 1}. {name}</button>)}
        </div>
        <h3 tabIndex={-1} ref={stepHeading} className="text-lg font-semibold">
          {copy.step(step + 1)} · {copy.steps[step]}
        </h3>
        {missingDialogue && <p role="alert">{copy.missingDialogue}</p>}
        {step === 0 && <>
          <h4 className="font-semibold">{noTracks ? 'Chọn nguồn chữ' : copy.sidecar}</h4>
          {noTracks && <label>
            <input type="checkbox" checked={embedded} onChange={event => {
              setEmbedded(event.target.checked);
              reset();
            }} /> Bản này có thoại tiếng Việt đọc được ngay trên hình
          </label>}
          <p>{noTracks ? copy.hardHelp : copy.sidecarHelp}</p>
          <label>{copy.rights}
            <input value={rights} onChange={event => {
              setRights(event.target.value);
              reset();
            }} />
          </label>
          <p className="text-sm text-text-muted">{copy.rightsHint}</p>
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
            <legend className="mb-1 font-semibold">{t.source}</legend>
            {Object.entries(t.methods).map(([key, name]) => <label key={key}>
              <input type="checkbox" checked={sources.includes(key)} onChange={event => {
                setSources(event.target.checked ? [...sources, key] : sources.filter(source => source !== key));
                reset();
              }} />{name}
            </label>)}
          </fieldset>
          <p className="text-sm text-text-muted">{copy.sourceHint}</p>
          <label>{t.audioCut}
            <input value={cut} onChange={event => {
              setCut(event.target.value);
              setBoundaries({});
              reset();
            }} />
          </label>
          <p className="text-sm text-text-muted">{copy.cutHelp}</p>
          <p className="font-semibold">{copy.sections}</p>
          <p className="text-sm text-text-muted">{copy.sectionsHint}</p>
          {boundaryNames.map((name, index) => <fieldset key={name} className="flex flex-wrap gap-x-4 gap-y-2">
            <legend className="mb-1 font-semibold">{copy.sectionsLabel[index]}</legend>
            {[true, false].map(applies => <label key={String(applies)}>
              <input type="radio" name={name} checked={sections[name] === applies} onChange={() => {
                setSections({ ...sections, [name]: applies });
                setOmitted({ ...omitted, [name]: '' });
                const next = { ...boundaries };
                delete next[name];
                setBoundaries(next);
                forget(name);
              }} />
              {applies ? copy.applicable : copy.omitted}
            </label>)}
            {sections[name] === false && <label className="w-full">Lý do không áp dụng · {name}
              <input required value={omitted[name] ?? ''} onChange={event => {
                setOmitted({ ...omitted, [name]: event.target.value });
                update(empty);
                onDirty?.(true);
              }} />
            </label>}
          </fieldset>)}
          {!!samples.length && <p>{copy.invalidate}</p>}
          {!rights.trim() && <p className="text-sm text-text-muted">{copy.needRights}</p>}
          {!sources.length && <p className="text-sm text-text-muted">{copy.needSource}</p>}
          {!cut.trim() && <p className="text-sm text-text-muted">{copy.needCut}</p>}
          {boundaryNames.some(name => sections[name] === undefined)
            && <p className="text-sm text-text-muted">{copy.needSections}</p>}
        </>}
        {step === 1 && <>
          {!duration ? <p>{copy.needDuration}</p>
            : duration < 3 ? <p role="alert">{copy.tooShort}</p>
              : !inRange && <p role="alert">{t.invalidOffset}</p>}
          <p role="status" ref={sampleStatus} tabIndex={-1} hidden={!!selection}>
            {t.recorded(samples.length)}
          </p>
          {selection && <SampleForm {...selection} media={media}
            onCancel={() => select(undefined)} onMark={mark} onSeek={seek} />}
          <div hidden={!!selection}>
            <fieldset className="grid min-w-0 grid-cols-1 gap-3" disabled={!inRange || duration < 3}>
              <p>{copy.startHelp}</p>
              <p className="text-sm text-text-muted">{copy.seekHelp}</p>
              <div className="flex flex-wrap gap-2">
                {positions.map((ms, i) => <Button variant="secondary" key={anchors[i]}
                  onClick={() => jump(anchors[i], range(i), ms)}>
                  {anchors[i]} · {clock(ms)}{checks[anchors[i]] && ' · ' + copy.checked}
                </Button>)}
                {!!shifted.signs.length && <Button variant="secondary"
                  onClick={() => jump(t.signs, shifted.signs[0])}>
                  {t.signs}{checks[t.signs] && ' · ' + copy.checked}
                </Button>}
              </div>
              {!!needed.length && <>
                <p>{copy.boundaryHelp}</p>
                {needed.map(name => <div key={name} className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setBoundary(name)}>
                    {boundaries[name] === undefined ? t.setBoundary(name) : copy.changeBoundary(name)}
                  </Button>
                  {boundaries[name] !== undefined &&
                    <Button variant="secondary" onClick={() => jumpAfter(name, boundaries[name])}>
                      {name} · {clock(boundaries[name])}{checks[name] && ' · ' + copy.checked}
                    </Button>}
                </div>)}
                {problem && <p role="alert">{problem}</p>}
              </>}
              {!!warnings.length && <>
                <p className="font-semibold">{copy.warnings(remaining, warnings.length)}</p>
                <p className="text-sm text-text-muted">{copy.warningHelp}</p>
                <div className="review-warnings">
                  {warnings.map(flag => <button type="button" key={flag.label} className="sample text-left"
                    onClick={() => jump(flag.label, flag)}>
                    {clock(flag.startMs)} – {clock(flag.endMs)} · {flag.label}
                    {checks[flag.label] && ' · ' + copy.checked}
                  </button>)}
                </div>
              </>}
              {!!cues.length && <details>
                <summary>{copy.near}</summary>
                <div className="mb-2 flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => jump(t.first, cues[0])}>{t.first}</Button>
                  <Button variant="secondary" onClick={() => jump(t.last, cues[cues.length - 1])}>{t.last}</Button>
                </div>
                <div className="review-grid">
                  {(['dialogue', 'signs'] as const).map(layer => {
                    const adjusted = shifted[layer];
                    if (!adjusted.length) return null;
                    const name = layer === 'dialogue' ? t.dialogue : t.signs;
                    const nearby = adjusted.findIndex(cue => cue.endMs > time);
                    const from = Math.max(0, (nearby === -1 ? adjusted.length - 1 : nearby) - 1);
                    return <div key={layer} className="grid content-start gap-2">
                      <h4 className="font-semibold">{name}</h4>
                      {adjusted.slice(from, from + 3).map((cue, i) => {
                        const source = timeline[layer][from + i];
                        return <button type="button" className="sample text-left" key={from + i}
                          onClick={() => jump(t.jumpCue(name, from + i + 1), cue)}>
                          {clock(source.startMs)} – {clock(source.endMs)} → {clock(cue.startMs)} – {clock(cue.endMs)}
                          <br />{cue.lines.map(plainText).join(' ')}
                        </button>;
                      })}
                    </div>;
                  })}
                </div>
              </details>}
            </fieldset>
          </div>
          {!noTracks && !selection && <details>
            <summary>{copy.offset}</summary>
            <div className="grid gap-3">
              <p>{copy.offsetHelp}</p>
              <p className="text-sm text-text-muted">{copy.invalidate}</p>
              <label>{t.offset}
                <input type="number" step="1" value={offset} onChange={event => {
                  setOffset(event.target.value);
                  reset();
                }} />
              </label>
              <Button variant="secondary" onClick={() => {
                setOffset('0');
                reset();
              }} disabled={integer && delta === 0}>{t.reset}</Button>
            </div>
          </details>}
          {!!missing.length && <p className="review-remaining">{copy.remaining(missing)}</p>}
          {verified && <p>{copy.warningsComplete}</p>}
        </>}
        {step > 0 && <>
          {drift && <p role="alert">{t.recheck}</p>}
          {excessive && <p role="alert">{t.excessive}</p>}
          {!!samples.length && <details hidden={!!selection}>
            <summary>{copy.reviewSamples}</summary>
            <ul>{samples.map(check => <li key={check.disposition}>
              <button type="button" className="underline" onClick={() => seek(check.startMs)}>
                {clock(check.startMs)} · {check.disposition}
              </button>
            </li>)}</ul>
          </details>}
        </>}
        {undo !== undefined && edit && step !== 2 && !selection && <Button variant="secondary"
          disabled={!integer || delta !== 0 || !undoInRange}
          onClick={() => save({ kind: 'offset', delta: undo }, true)}>{t.undo(undo)}</Button>}
        <div hidden={step !== 2}>
          <label>{copy.scope}
            <textarea value={scope} onChange={event => setScope(event.target.value)} />
          </label>
          <p className="text-sm text-text-muted">{copy.scopeHint}</p>
          <ReviewDecision rights={rights} sources={sources} scope={scope} cut={cut} hard={hard}
            delta={delta} ready={step === 2 && verified}
            attestations={attestations} needsReason={excessive || spread > 0} excessive={excessive}
            update={next => {
              if (next.sync !== 'ok' && next.sync !== attestations.sync) record({});
              update(next);
            }} evidence={evidence} save={save} />
        </div>
        {!selection && <div className="flex flex-wrap gap-2">
          {step > 0 && <Button variant="secondary" onClick={() => go(step - 1)}>{copy.back}</Button>}
          {step < 2 && <Button disabled={step === 0 ? !prepared : !verified} onClick={() => go(step + 1)}>
            {copy.next(copy.steps[step + 1])}
          </Button>}
        </div>}
      </div>
    </div>}
  </div>;
}
