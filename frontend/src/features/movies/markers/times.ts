export interface Interval {
  startMs: number;
  endMs: number;
}

export interface Chapter {
  timeMs: number;
  label: string;
}

export interface MarkerTimes {
  opening?: Interval;
  ending?: Interval;
  chapters: Chapter[];
}

export const importLimit = 128 * 1024;

export function formatTime(ms: number) {
  const minutes = String(Math.floor(ms / 60000)).padStart(2, '0');
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  return minutes + ':' + seconds + '.' + String(ms % 1000).padStart(3, '0');
}

export function parseTime(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const parsed = /^(\d{1,4}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(trimmed);
  if (!parsed) return NaN;
  return Number(parsed[1]) * 60000 + Number(parsed[2]) * 1000 + Number((parsed[3] ?? '').padEnd(3, '0'));
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function object(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => fields.includes(key));
}

function interval(value: unknown, end: number): value is Interval {
  return object(value, ['startMs', 'endMs']) && integer(value.startMs) && integer(value.endMs)
    && value.startMs < value.endMs && value.endMs <= end;
}

const unsafe = /[\p{Cc}\p{Cs}<>\uFEFF\u202a-\u202e\u2066-\u2069]/u;

export function validTimes(value: unknown, end: number): value is MarkerTimes {
  if (!integer(end) || !end || !object(value, ['opening', 'ending', 'chapters'])) return false;
  const { opening, ending, chapters } = value;
  if (opening !== undefined && !interval(opening, end)) return false;
  if (ending !== undefined && !interval(ending, end)) return false;
  if (opening && ending && opening.endMs > ending.startMs) return false;
  if (!Array.isArray(chapters) || chapters.length > 200) return false;
  let previous = -1;
  for (const point of chapters) {
    if (!object(point, ['timeMs', 'label']) || !integer(point.timeMs)
        || point.timeMs <= previous || point.timeMs >= end
        || typeof point.label !== 'string' || !point.label.trim()
        || [...point.label].length > 100 || unsafe.test(point.label)) return false;
    previous = point.timeMs;
  }
  return true;
}

/** Check the original JSON tokens before accepting the parsed value.
 * A duplicate (including an escaped spelling) adds a key that JSON.parse dropped.
 * Count only structural colons outside strings. All number tokens must be integers.
 */
export function parseImport(text: string, end: number): MarkerTimes {
  if (new TextEncoder().encode(text).length > importLimit) throw new RangeError('size');
  const data: unknown = JSON.parse(text);
  if (!validTimes(data, end)) throw new TypeError('markers');
  let fields = 0;
  for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"|:|-?[\d.eE+-]+/g)) {
    if (token === ':') fields++;
    else if (!token.startsWith('"') && !/^\d+$/.test(token)) throw new TypeError('integer');
  }
  const expected = 1 + (data.opening ? 3 : 0) + (data.ending ? 3 : 0) + 2 * data.chapters.length;
  if (fields !== expected) throw new TypeError('duplicate');
  return data;
}
