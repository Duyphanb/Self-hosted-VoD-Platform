import { describe, expect, it } from 'vitest';
import { compositeCues, findActiveCue, nativeCueText } from './compositeCues';
import { inspectFile, MAX_SUBTITLE_BYTES, parseCanonicalVtt } from './subtitleCues';

const encoder = new TextEncoder();
const track = (text: string) => encoder.encode('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n' + text + '\n\n');

describe('canonical Vietnamese WebVTT', () => {
  it('matches the SRT and WebVTT golden bytes from P17 CueParserTest.goldenAndSavedUndo', async () => {
    const line = '<i>Chào <b>bạn</b></i><u>!</u> A & B &amp; C';
    const canonical = 'WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n'
      + '<i>Chào <b>bạn</b></i><u>!</u> A &amp; B &amp; C\n\n';
    for (const [name, text] of [
      ['vi.srt', '\ufeff1\n00:00:00,000 --> 00:00:06,000\n' + line + '\r\n'],
      ['vi.vtt', 'WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n' + line]
    ]) {
      const file = { name, size: text.length, arrayBuffer: async () => encoder.encode(text).buffer } as File;
      const cues = await inspectFile(file, 6);
      expect(cues).toEqual(parseCanonicalVtt(encoder.encode(canonical), 6));
      expect(nativeCueText(cues[0].lines[0])).toBe(canonical.split('\n')[3]);
    }
  });

  it('splits on both layers, removing only matching active NFC lines across roles', () => {
    const dialogue = parseCanonicalVtt(track('<i>Chào</i>\nBạn'));
    const signs = parseCanonicalVtt(track('<b>Chào</b>'));
    signs[0].startMs = 300;
    signs[0].endMs = 700;
    const cues = compositeCues(dialogue, signs);
    const linesAt = (time: number) => findActiveCue(cues, time)?.lines.map(nativeCueText);
    expect(linesAt(0)).toEqual(['<i>Chào</i>', 'Bạn']);
    expect(linesAt(300)).toEqual(['<b>Chào</b>', 'Bạn']);
    expect(linesAt(699.9)).toEqual(linesAt(300));
    expect(linesAt(700)).toEqual(linesAt(0));
    expect(linesAt(1000)).toBeUndefined();
  });
  it('keeps the first forced styling only once when both roles contain the same line', () => {
    const dialogue = parseCanonicalVtt(track('<i>Lối ra</i>\nĐi thôi'));
    const signs = parseCanonicalVtt(track('<b>Lối ra</b>\nLối ra'));
    dialogue[0].startMs = 300;
    const cues = compositeCues(dialogue, signs);
    expect(cues[0].lines.map(nativeCueText)).toEqual(['<b>Lối ra</b>', 'Lối ra']);
    expect(cues[1].lines.map(nativeCueText)).toEqual(['<b>Lối ra</b>', 'Đi thôi']);
  });

  it('preserves nested and adjacent emphasis, combining marks and a single decode of ampersands', () => {
    expect(parseCanonicalVtt(track('<i>Cha\u0300o <b>bạn</b></i><u> &amp;amp;</u>'))).toEqual([{
      startMs: 0,
      endMs: 1000,
      lines: [[
        { style: 'i', children: ['Cha\u0300o ', { style: 'b', children: ['bạn'] }] },
        { style: 'u', children: [' &amp;'] }
      ]]
    }]);
  });

  it.each([
    '<script>Chào</script>', '<i onclick=x>Chào</i>', '<I>Chào</I>', '<i><i>Chào</i></i>',
    '<i><b>Chào</i></b>', '<i>chữ\nchữ</i>', '<i> </i>', 'A & B', '&#60;i&#62;',
    '&lt;i&gt;', 'A &amp B', '{\\an8}Chào', 'a --> b', 'a\u202eb',
    'a\nb\nc', 'ắ'.repeat(81)
  ])('rejects invalid payload %s', text => {
    expect(() => parseCanonicalVtt(track(text))).toThrow(expect.objectContaining({ cueNumber: 1 }));
  });

  it('reports the last bad cue without returning the accepted prefix', () => {
    const input = 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nĐầu\n\n'
      + '00:00:00.999 --> 00:00:02.000\nCuối\n\n';
    expect(() => parseCanonicalVtt(encoder.encode(input))).toThrow(expect.objectContaining({ cueNumber: 2 }));
  });

  it('accepts the verified duration boundary and rejects excess', () => {
    expect(parseCanonicalVtt(track('Biên'), 1)[0].endMs).toBe(1000);
    expect(() => parseCanonicalVtt(track('Biên'), 0.999)).toThrow();
  });

  it('rejects malformed UTF-8 and the byte ceiling before decoding', () => {
    const invalid = track('x');
    invalid[invalid.length - 3] = 255;
    expect(() => parseCanonicalVtt(invalid)).toThrow();
    expect(() => parseCanonicalVtt(new Uint8Array(MAX_SUBTITLE_BYTES + 1))).toThrow();
  });
});
