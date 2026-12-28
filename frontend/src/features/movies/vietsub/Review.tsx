import { vietnameseStrings } from '../../../strings/vi';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../components/Button';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import { mediaTimeMs, plainText } from '../../player/compositeCues';
import type { Change, Sample, Snapshot, Timeline } from './adminApi';
import type { AdminEpisode } from '../catalogAdminApi';
import { Preview } from './Preview';
import { clock, cueWarnings, reviewEvidence, samplePositions, shift, withinBounds } from './timing';

const t = vietnameseStrings.vietsubAdmin;

interface Props {
  snapshot: Snapshot;
  episode: AdminEpisode;
  editable: boolean;
  timeline: Timeline;
  identity: AuthenticationSnapshot;
  undo?: number;
  onInvalid: (error?: unknown) => void;
  save: (change: Change, undo?: boolean) => void;
}

const { methods, anchors } = t;
type Check = Sample & { delay: number };
type SampleRange = Pick<Sample, 'startMs' | 'endMs'>;

export function Review({ editable, episode, snapshot, timeline, identity, undo, save, onInvalid }: Props) {
  const media = useRef<HTMLVideoElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const sampleStatus = useRef<HTMLParagraphElement>(null);
  const finishSample = () => {
    select(undefined);
    const target = opener.current;
    opener.current = null;
    // Playback may have moved the selected cue out of the list or its details may be closed.
    target?.focus();
    if (document.activeElement !== target) sampleStatus.current?.focus();
  };
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [cut, setCut] = useState('');
  const [offset, setOffset] = useState('0');
  const [checks, record] = useState<Record<string, Check>>({});
  const [selection, select] = useState<{ label: string; range?: SampleRange }>();
  const label = selection?.label ?? '';
  const [boundaries, setBoundaries] = useState<Record<string, number>>({});
  const [explanation, explain] = useState('');
  const [delay, measure] = useState('');
  const [finding, describe] = useState('');
  const [risk, hold] = useState('');
  const [problem, warn] = useState('');
  const delta = Number(offset);
  const integer = /^[+-]?\d+$/.test(offset) && Number.isSafeInteger(delta);
  const shifted = useMemo(() => shift(timeline, integer ? delta : 0), [timeline, integer, delta]);
  const limit = Math.min(duration, snapshot.durationSeconds * 1000);
  const inRange = integer && withinBounds(shifted, limit);
  const undoInRange = useMemo(() => undo !== undefined && withinBounds(shift(timeline, undo), limit),
    [timeline, undo, limit]);
  const hard = !snapshot.tracks.length;
  const cues = shifted.dialogue.length ? shifted.dialogue : shifted.signs;

  const warnings = useMemo(() => (['dialogue', 'signs'] as const).flatMap(layer =>
    cueWarnings(shifted[layer]).map(({ index, flags, startMs, endMs }) => ({
      cue: t.cue(layer === 'dialogue', index + 1),
      label: t.cue(layer === 'dialogue', index + 1) + ' · ' + flags,
      startMs, endMs
    }))), [shifted]);
  const samples = Object.values(checks);
  const delays = samples.map(check => check.delay);
  const spread = Math.max(...delays) - Math.min(...delays);
  const excessive = delays.some(value => Math.abs(value) > 300);
  const drift = spread > 300;
  const needsReason = excessive || spread > 0;
  const issues = warnings.some(flag => !checks[flag.label]);
  const verified = !label && [...anchors, ...Object.keys(boundaries)].every(anchor => checks[anchor])
    && !issues && !drift && risk === 'ok' && (!needsReason || !!explanation.trim())
    && (!timeline.signs.length || !!checks[t.signs]);
  const reset = (value: string) => {
    setOffset(value);
    explain('');
    record({});
    select(undefined);
    measure('');
    describe('');
    hold('');
    warn('');
  };
  const jump = (name: string, destination: number | SampleRange) => {
    // Keep the selected range even when preroll or seeking changes the nearby cue buttons.
    const ms = typeof destination === 'number' ? destination : destination.startMs;
    opener.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    select({ label: name, range: typeof destination === 'number' ? undefined : destination });
    explain('');
    hold('');
    warn('');
    record(current => {
      const next = { ...current };
      delete next[name];
      return next;
    });
    describe('');
    measure('');
    const video = media.current!;
    video.currentTime = Math.max(0, ms - 1500) / 1000;
    const target = opener.current;
    void video.play().catch(() => {
      if (target && document.activeElement === target && opener.current === target) video.focus();
    });
  };
  const positions = samplePositions(cues, duration);
  const jumpAfter = (name: string, ms: number) => {
    const speech = cues.find(cue => cue.endMs > ms);
    jump(name, speech ? { startMs: Math.max(ms, speech.startMs), endMs: speech.endMs } : ms);
  };
  const setBoundary = (name: string) => {
    const ms = mediaTimeMs(media.current!.currentTime);
    setBoundaries(current => ({ ...current, [name]: ms }));
    jumpAfter(name, ms);
  };
  const mark = () => {
    const video = media.current!;
    const startMs = mediaTimeMs(video.currentTime);
    const warning = warnings.find(flag => flag.label === label);
    const target = selection?.range ?? (label === t.signs
      ? shifted.signs.find(cue => startMs >= cue.startMs && startMs < cue.endMs) : undefined);
    const endMs = Math.min(duration, startMs + 1000, target?.endMs ?? duration);
    const boundary = boundaries[label];
    if (video.seeking || video.readyState < 2 || !Number.isFinite(startMs) || startMs < 0 || startMs >= endMs
      || (target && (startMs < target.startMs || startMs >= target.endMs))
      || (boundary !== undefined && startMs < boundary)
      || (label === t.signs && !target)) {
      warn(t.needFrame);
      return;
    }
    if (anchors.includes(label)) {
      const other = anchors.filter(name => name !== label).some(name => checks[name]?.startMs === startMs);
      if (other || (label === anchors[0] && startMs > duration / 3)
        || (label === anchors[1] && (startMs < duration / 3 || startMs > 2 * duration / 3))
        || (label === anchors[2] && startMs < 2 * duration / 3)) {
        warn(t.needAnchors);
        return;
      }
    }
    video.pause();
    record({ ...checks, [label]: { startMs: warning?.startMs ?? startMs, endMs: warning?.endMs ?? endMs,
      delay: Number(delay),
      disposition: `${label} · ${delay} ms · ${finding.trim()}` } });
    warn('');
    finishSample();
  };
  const approve = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '').trim();
    const sourceMethods = form.getAll('source').map(String);
    const aiAttested = form.has('ai');
    if (!sourceMethods.length || !field('rights') || !cut.trim() || !field('scope')
      || (!aiAttested && sourceMethods.some(method => ['AI', 'ASR'].includes(method)))) {
      warn(t.needEvidence);
      return;
    }
    const evidence = reviewEvidence(checks, warnings);
    save({ kind: 'decision', value: {
      decision: 'APPROVE', mode: hard ? 'HARD' : 'SIDECAR', rightsReference: field('rights'),
      cutIdentity: cut.trim(), qaScope: field('scope').replace(/[\r\n\t]+/g, ' '),
      sourceMethods, aiAttested, hardsubConfirmed: hard,
      samples: evidence.samples,
      flagDispositions: [...evidence.flagDispositions,
        ...(needsReason ? [t.exception(explanation.trim())] : [])]
    } });
  };

  return <>
    {editable && <label>{t.audioCut}
      <input value={cut} onChange={event => {
        setCut(event.target.value);
        reset(offset);
      }} />
    </label>}
    <Preview episode={episode} media={media} snapshot={snapshot} identity={identity}
      timeline={inRange ? shifted : timeline}
      onTime={setTime} onDuration={setDuration} onInvalid={onInvalid} />
    {!hard && <>
      <div className="review-grid">
        <label>{t.offset}
          <input type="number" step="1" value={offset} onChange={event => reset(event.target.value)} />
        </label>
        <Button variant="secondary" onClick={() => reset('0')}>{t.reset}</Button>
        {editable && undo !== undefined && <Button variant="secondary" disabled={!integer || delta !== 0 || !undoInRange}
          onClick={() => save({ kind: 'offset', delta: undo }, true)}>{t.undo(undo)}</Button>}
      </div>
      {!inRange && !!duration && <p role="alert">{t.invalidOffset}</p>}
      <div className="review-grid">
        {(['dialogue', 'signs'] as const).map(layer => {
          const adjusted = shifted[layer];
          if (!adjusted.length) return null;
          const name = layer === 'dialogue' ? t.dialogue : t.signs;
          const nearby = adjusted.findIndex(cue => cue.endMs > time);
          const from = Math.max(0, (nearby === -1 ? adjusted.length - 1 : nearby) - 1);
          return <div key={layer} className="grid content-start gap-2">
            <h3 className="font-semibold">{name}</h3>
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
    </>}
    <div className="flex flex-wrap gap-2">
      {positions.map((ms, i) => <Button variant="secondary" key={anchors[i]}
        onClick={() => jump(anchors[i], ms)}>{anchors[i]} · {clock(ms)}</Button>)}
      {!!cues.length && <>
        <Button variant="secondary" onClick={() => jump(t.first, cues[0])}>{t.first}</Button>
        <Button variant="secondary" onClick={() => jump(t.last, cues[cues.length - 1])}>{t.last}</Button>
      </>}
      {t.boundaryNames.map(name => <div key={name}>
        <Button variant="secondary" onClick={() => setBoundary(name)}>{t.setBoundary(name)}</Button>
        {boundaries[name] !== undefined && <Button variant="secondary" onClick={() => jumpAfter(name, boundaries[name])}>
          {name} · {clock(boundaries[name])}
        </Button>}
      </div>)}
      {!!shifted.signs.length && <Button variant="secondary"
        onClick={() => jump(t.signs, shifted.signs[0].startMs)}>{t.signs}</Button>}
    </div>
    {!!warnings.length && <details>
      <summary>{t.warningCount(warnings.length)}</summary>
      {warnings.map(flag => <div key={flag.label}>
        <button type="button" className="underline" onClick={() => jump(flag.label, flag)}>
          {clock(flag.startMs)} – {clock(flag.endMs)} · {flag.label} {checks[flag.label] && '✓'}
        </button>
      </div>)}
    </details>}
    {label && <Button variant="secondary" onClick={finishSample}>{t.cancel}</Button>}
    <p role="status" ref={sampleStatus} tabIndex={-1}>{label ? t.checking(label) : t.recorded(samples.length)}</p>
    {label && <div className="review-grid">
      <label>{t.delay}
        <input type="number" step="1" value={delay} onChange={event => measure(event.target.value)} />
      </label>
      <label>{t.result}
        <input value={finding} onChange={event => describe(event.target.value)} />
      </label>
      <Button disabled={!inRange || !finding.trim() || !/^[+-]?\d+$/.test(delay)
        || !Number.isSafeInteger(Number(delay))}
        onClick={mark}>{t.mark}</Button>
    </div>}
    <ul>{samples.map(check => <li key={check.disposition}>
      <button type="button" className="underline" onClick={() => {
        // Seek inside the first millisecond. Chromium can land 1 µs before a requested cue boundary.
        media.current!.currentTime = (check.startMs + 0.5) / 1000;
      }}>{clock(check.startMs)} · {check.disposition}</button>
    </li>)}</ul>
    <label>{t.sync}
      <select value={risk} onChange={event => {
        if (event.target.value !== 'ok') record({});
        hold(event.target.value);
      }}>
        <option value="">{t.assess}</option>
        <option value="ok">{t.ok}</option>
        <option value="drift">{t.drift}</option>
        <option value="cut">{t.mismatch}</option>
      </select>
    </label>
    {(drift || (risk && risk !== 'ok')) && <p role="alert">{t.recheck}</p>}
    {excessive && <p role="alert">{t.excessive}</p>}
    {needsReason && !drift && <label>{t.reason}
      <input value={explanation} onChange={event => explain(event.target.value)} />
    </label>}
    {problem && <p role="alert">{problem}</p>}
    {editable && !verified && <p className="text-sm text-text-muted">
      {t.instructions}
    </p>}
    {editable && (delta !== 0 && !hard ? <Button disabled={!inRange || !verified || excessive}
      onClick={() => save({ kind: 'offset', delta })}>{t.confirmOffset(delta)}</Button> :
      <form onSubmit={approve} className="grid gap-4">
        <h3 className="font-semibold">{hard ? t.hard : t.sidecar}</h3>
        {!hard && !timeline.dialogue.length && <p role="alert">{t.missingDialogue}</p>}
        <div className="review-grid">
          <label>{t.rightsReference}<input name="rights" required /></label>
          <label>{t.scope}<textarea name="scope" required /></label>
        </div>
        <fieldset className="flex flex-wrap gap-3">
          <legend>{t.source}</legend>
          {Object.entries(methods).map(([key, name]) => <label key={key}>
            <input type="checkbox" name="source" value={key} />{name}
          </label>)}
        </fieldset>
        <label><input type="checkbox" name="ai" />{t.aiChecked}</label>
        <label><input type="checkbox" required />
          {hard ? t.hardChecked : t.sidecarChecked}
        </label>
        <Button type="submit" disabled={!verified || !inRange || (!hard && !timeline.dialogue.length)}>
          {t.approve}
        </Button>
      </form>)}
  </>;
}
