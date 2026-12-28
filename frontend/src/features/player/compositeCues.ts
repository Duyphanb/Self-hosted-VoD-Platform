import type { CueToken, SubtitleCue } from './subtitleCues';

export function compositeCues(dialogue: SubtitleCue[], signs: SubtitleCue[]): SubtitleCue[] {
  const boundaries = [...new Set([...dialogue, ...signs].flatMap(cue => [cue.startMs, cue.endMs]))]
    .sort((a, b) => a - b);
  const result: SubtitleCue[] = [];
  let dialogueIndex = 0;
  let signsIndex = 0;
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const startMs = boundaries[index];
    while (dialogue[dialogueIndex]?.endMs <= startMs) dialogueIndex++;
    while (signs[signsIndex]?.endMs <= startMs) signsIndex++;
    const forced = signs[signsIndex];
    const spoken = dialogue[dialogueIndex];
    const signsAtTime = forced?.startMs <= startMs ? forced.lines : [];
    const dialogueAtTime = spoken?.startMs <= startMs ? spoken.lines : [];
    const forcedText = signsAtTime.map(line => plainText(line).normalize('NFC'));
    const spokenText = dialogueAtTime.map(line => plainText(line).normalize('NFC'));
    const lines = signsAtTime.filter((_, i) =>
      !spokenText.includes(forcedText[i]) || forcedText.indexOf(forcedText[i]) === i);
    lines.push(...dialogueAtTime.filter((_, i) => !forcedText.includes(spokenText[i])));
    if (lines.length) result.push({ startMs, endMs: boundaries[index + 1], lines });
  }
  return result;
}

export function plainText(tokens: CueToken[]): string {
  return tokens.map(token => typeof token === 'string' ? token : plainText(token.children)).join('');
}

export function nativeCueText(tokens: CueToken[]): string {
  return tokens.map(token => typeof token === 'string'
    ? token.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    : `<${token.style}>${nativeCueText(token.children)}</${token.style}>`).join('');
}

// Compare in the media clock's unit. For example, 1.001 * 1000 falls just below 1001.
// A genuinely earlier frame must still belong to the preceding millisecond.
export function mediaTimeMs(seconds: number) {
  const nearest = Math.round(seconds * 1000);
  return seconds < nearest / 1000 ? nearest - 1 : nearest;
}

export function findActiveCue(cues: SubtitleCue[], atMs: number): SubtitleCue | undefined {
  let start = 0;
  let end = cues.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (cues[middle].startMs <= atMs) start = middle + 1;
    else end = middle;
  }
  const candidate = cues[start - 1];
  return candidate && atMs < candidate.endMs ? candidate : undefined;
}
