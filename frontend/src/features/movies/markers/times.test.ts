import { describe, expect, it } from 'vitest';
import { formatTime, parseTime, parseImport } from './times';

describe('marker inputs', () => {
  it('preserves milliseconds across an hour without deriving a frame rate', () => {
    expect(formatTime(3600123)).toBe('60:00.123');
    expect(parseTime(' 60:00.123 ')).toBe(3600123);
    expect(parseTime('0:01.5')).toBe(1500);
    expect(parseTime('01:10.05')).toBe(70050);
    expect(parseTime('')).toBeNull();
    for (const invalid of ['1:60', '-0:30', '2:5', '1:20.3333', '0x1:45', '1:12e5']) {
      expect(parseTime(invalid)).toBeNaN();
    }
  });

  it('keeps explicit emptiness and adjacent ranges', () => {
    expect(parseImport('{"chapters":[]}', 500)).toEqual({ chapters: [] });
    const valid = {
      opening: { startMs: 0, endMs: 400 },
      ending: { startMs: 400, endMs: 500 },
      chapters: [{ timeMs: 0, label: 'Sớm mai "trên bến"' }, { timeMs: 499, label: '🌸'.repeat(100) }]
    };
    expect(parseImport(JSON.stringify(valid), 500)).toEqual(valid);
  });

  it.each([
    '{"chapters":[],"chapters":[]}',
    '{"chapters":[],"\\u0063hapters":[]}',
    '{"chapters":[{"timeMs":1,"timeMs":2,"label":"a"}]}',
    '{"chapters":[{"timeMs":500,"label":"Hết"}]}',
    '{"chapters":[{"timeMs":1,"label":"x"},{"timeMs":1,"label":"y"}]}',
    '{"chapters":[{"timeMs":4,"label":"<i>thử</i>"}]}',
    '{"chapters":[{"timeMs":0,"label":"\\uD800"}]}',
    '{"chapters":[{"timeMs":1.0,"label":"x"}]}',
    '{"chapters":[],"opening":{"startMs":10,"endMs":5}}',
    '{"chapters":[],"ending":{"startMs":200,"endMs":501}}',
    '{"chapters":[],"opening":{"startMs":10,"endMs":401},"ending":{"startMs":400,"endMs":500}}',
    '{"chapters":[],"attempt":"1"}'
  ])('rejects a whole invalid import %s', text => {
    expect(() => parseImport(text, 500)).toThrow();
  });
});
