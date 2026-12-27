import { vietnameseStrings } from '../../../strings/vi';
import { plainText } from '../../player/compositeCues';
import type { SubtitleCue } from '../../player/subtitleCues';
import type { Sample, Timeline } from './adminApi';

const t = vietnameseStrings.vietsubAdmin;

export function sameTimeline(left: Timeline, right: Timeline) {
  return JSON.stringify(left.dialogue) === JSON.stringify(right.dialogue)
    && JSON.stringify(left.signs) === JSON.stringify(right.signs);
}

export function shift(timeline: Timeline, offsetMs: number): Timeline {
  const adjust = (cue: SubtitleCue) => ({
    ...cue, startMs: cue.startMs + offsetMs, endMs: cue.endMs + offsetMs
  });
  return { dialogue: timeline.dialogue.map(adjust), signs: timeline.signs.map(adjust) };
}

export function withinBounds(timeline: Timeline, limitMs: number) {
  return limitMs > 0 && [timeline.signs, timeline.dialogue].every(layer =>
    !layer.length || (layer[0].startMs >= 0 && layer[layer.length - 1].endMs <= Math.min(43_200_000, limitMs)));
}

export function cueWarnings(cues: SubtitleCue[]) {
  const seen = new Set<string>();
  return cues.flatMap((cue, index) => {
    const text = cue.lines.map(line => plainText(line).normalize('NFC').replace(/\s+/gu, ' ').trim());
    const joined = text.join(' ');
    const flags: string[] = [];
    if (text.some(line => [...line].length > 42)) flags.push(t.longLine);
    if ([...joined].length * 1000 > 17 * (cue.endMs - cue.startMs)) flags.push(t.fast);
    if (seen.has(joined)) flags.push(t.repeated);

    if (/[^\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]/u.test(joined)) flags.push(t.differentScript);
    seen.add(joined);
    const warnings = [];
    const previous = cues[index - 1];
    if (previous && cue.startMs - previous.endMs > 3000) {
      warnings.push({ index, flags: t.gap, startMs: previous.endMs, endMs: cue.startMs });
    }
    if (flags.length) warnings.push({ index, flags: flags.join(', '), startMs: cue.startMs, endMs: cue.endMs });
    return warnings;
  });
}

// Store a repeated finding once, with an explicit reference from every checked cue and time range.
export function reviewEvidence(checks: Record<string, Sample>, warnings: { label: string; cue: string }[]) {
  const flagged = new Set(warnings.map(item => item.label));
  const samples = Object.entries(checks)
    .filter(([name]) => !flagged.has(name))
    .map(([, { startMs, endMs, disposition }]) => ({ startMs, endMs, disposition }));
  const findings = new Map<string, number>();
  let previousCue: string | undefined;
  for (const { cue, label } of warnings) {
    const { startMs, endMs, disposition } = checks[label];
    const prefix = cue + ' · ';
    const finding = disposition.startsWith(prefix) ? disposition.slice(prefix.length) : disposition;
    if (!findings.has(finding)) findings.set(finding, findings.size + 1);
    const reference = '#' + findings.get(finding);
    // A gap and the following flagged cue share a boundary. Keep both findings and the exact split.
    const previous = samples[samples.length - 1];
    if (previousCue === cue && previous.endMs === startMs) {
      previous.endMs = endMs;
      previous.disposition += ' | ' + startMs + ' ms | ' + reference;
    } else {
      samples.push({ startMs, endMs, disposition: prefix + reference });
    }
    previousCue = cue;
  }
  const flagDispositions = Array.from(findings, ([finding, id]) => '#' + id + ' · ' + finding);
  return { samples, flagDispositions };
}

export function samplePositions(cues: SubtitleCue[], duration: number) {
  return [0.05, 0.5, 0.9].map((fraction, index) => {
    const start = Math.ceil(duration * index / 3);
    const end = Math.ceil(duration * (index + 1) / 3);
    const target = Math.floor(duration * fraction);
    const active = cues.filter(cue => cue.endMs > start && cue.startMs < end);
    if (!active.length) return target;
    if (index === 0) return active[0].startMs;
    if (index === 2) return Math.max(start, active[active.length - 1].startMs);
    const middle = active.reduce((a, b) => Math.abs(a.startMs - target) < Math.abs(b.startMs - target) ? a : b);
    return Math.max(start, middle.startMs);
  });
}

export function clock(ms: number) {
  const seconds = Math.abs(ms) / 1000;
  return (ms < 0 ? '−' : '') + Math.floor(seconds / 60) + ':' + (seconds % 60).toFixed(3).padStart(6, '0');
}
