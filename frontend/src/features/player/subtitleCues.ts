export type CueStyle = 'i' | 'b' | 'u';

export type CueToken = string | { style: CueStyle; children: CueToken[] };

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  lines: CueToken[][];
}

export const MAX_SUBTITLE_BYTES = 2_097_152;

const timing = /^(\d{2}):([0-5]\d):([0-5]\d)\.(\d{3}) --> (\d{2}):([0-5]\d):([0-5]\d)\.(\d{3})$/;
const token = /<(\/?)([ibu])>/y;
const control = /[\p{Cc}\u202a-\u202e\u2066-\u2069\ufeff>]/u;
const space = /\p{White_Space}/u;
const encoder = new TextEncoder();

export class InvalidSubtitleError extends Error {
  constructor(readonly cueNumber?: number) {
    super('Invalid canonical WebVTT');
    this.name = 'InvalidSubtitleError';
  }
}

export function parseCanonicalVtt(bytes: Uint8Array, durationSeconds?: number | null): SubtitleCue[] {
  if (!bytes.length || bytes.length > MAX_SUBTITLE_BYTES) throw new InvalidSubtitleError();
  let input: string;
  try {
    input = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new InvalidSubtitleError();
  }
  if (!input.startsWith('WEBVTT\n\n') || !input.endsWith('\n\n')) throw new InvalidSubtitleError();
  const blocks = input.slice(8, -2).split('\n\n', 5_001);
  if (blocks.length > 5_000) throw new InvalidSubtitleError();

  const limit = Math.min(43_200_000, (durationSeconds ?? Infinity) * 1_000);
  let previousEnd = 0;
  return blocks.map((block, index) => {
    const [header, ...lines] = block.split('\n', 4);
    const match = timing.exec(header);
    if (!match || match[0] !== header || lines.length < 1 || lines.length > 2) {
      throw new InvalidSubtitleError(index + 1);
    }
    const startMs = milliseconds(match, 1);
    const endMs = milliseconds(match, 5);
    if (startMs < previousEnd || endMs <= startMs || endMs - startMs > 30_000 || endMs > limit) {
      throw new InvalidSubtitleError(index + 1);
    }
    previousEnd = endMs;
    return { startMs, endMs, lines: lines.map(line => parseLine(line, index + 1)) };
  });
}

function milliseconds(match: RegExpExecArray, offset: number): number {
  return Number(match[offset]) * 3_600_000 + Number(match[offset + 1]) * 60_000
    + Number(match[offset + 2]) * 1_000 + Number(match[offset + 3]);
}

/** Local D2 preflight. The upload always uses the original file, never reconstructed text. */
export async function inspectFile(file: File, seconds: number): Promise<SubtitleCue[]> {
  if (file.size > 1_048_576 || !/\.(srt|vtt)$/i.test(file.name)) throw new InvalidSubtitleError();
  const srt = /\.srt$/i.test(file.name);
  let input: string;
  try {
    input = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).replace(/\r\n/g, '\n');
  } catch {
    throw new InvalidSubtitleError();
  }
  if (!srt && !input.startsWith('WEBVTT\n\n')) throw new InvalidSubtitleError();
  const blocks = input.slice(srt ? 0 : 8).replace(/\n{1,2}$/, '').split('\n\n', 5_001);
  if (blocks.length > 5_000) throw new InvalidSubtitleError();
  const output = blocks.map((block, index) => {
    const lines = block.split('\n', 5);
    if (srt && lines.shift() !== String(index + 1)) throw new InvalidSubtitleError(index + 1);
    let header = lines.shift() ?? '';
    if (srt) {
      if (header[8] !== ',' || header[25] !== ',') throw new InvalidSubtitleError(index + 1);
      header = header.replace(/,/g, '.');
    }
    if (lines.length > 2) throw new InvalidSubtitleError(index + 1);
    const escaped = lines.map(line => {
      if (encoder.encode(line).length > 1024 || /&(?!amp;)[a-zA-Z0-9#]/.test(line)) {
        throw new InvalidSubtitleError(index + 1);
      }
      return line.replace(/&(?!amp;)/g, '&amp;');
    });
    return [header, ...escaped].join('\n');
  });
  return parseCanonicalVtt(encoder.encode('WEBVTT\n\n' + output.join('\n\n') + '\n\n'), seconds);
}

function parseLine(line: string, cueNumber: number): CueToken[] {
  const invalid = () => new InvalidSubtitleError(cueNumber);
  if (encoder.encode(line).length > 5_120) throw invalid();

  const root: CueToken[] = [];
  const stack: { style: CueStyle; children: CueToken[]; openedAt: number }[] = [];
  let offset = 0;
  let characters = 0;
  let visible = 0;
  let tags = 0;
  let text = '';

  while (offset < line.length) {
    const current = stack[stack.length - 1];
    const children = current?.children ?? root;
    if (line[offset] === '<') {
      if (text) children.push(text);
      text = '';
      token.lastIndex = offset;
      const match = token.exec(line);
      if (!match || ++tags > 32) throw invalid();
      const style = match[2] as CueStyle;
      if (match[1]) {
        if (current?.style !== style || current.openedAt === visible) throw invalid();
        stack.pop();
      } else {
        if (stack.some(entry => entry.style === style)) throw invalid();
        const span = { style, children: [] as CueToken[] };
        children.push(span);
        stack.push({ ...span, openedAt: visible });
      }
      offset = token.lastIndex;
      continue;
    }

    const character = String.fromCodePoint(line.codePointAt(offset)!);
    if (++characters > 80 || control.test(character) || line.startsWith('{\\', offset)) throw invalid();
    if (character === '&') {
      if (!line.startsWith('&amp;', offset)) throw invalid();
      offset += 5;
    } else {
      offset += character.length;
    }
    if (!space.test(character)) visible++;
    text += character;
  }

  if (!visible || stack.length) throw invalid();
  if (text) root.push(text);
  return root;
}
