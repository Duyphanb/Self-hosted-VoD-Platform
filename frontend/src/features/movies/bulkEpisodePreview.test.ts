import { describe, expect, it } from 'vitest';
import { vietnameseStrings as strings } from '../../strings/vi';
import { previewEpisodes, suggestedStart, type BulkDraft } from './bulkEpisodePreview';

const range: BulkDraft = { paste: false, from: '9', to: '16', names: '', pattern: '{n}' };
const preview = (patch: Partial<BulkDraft>) => previewEpisodes({ ...range, ...patch }, []);
const text = strings.bulk;

describe('bulk draft preview', () => {
  it('suggests a label only for unambiguous numbers, independently of ordinals', () => {
    expect(suggestedStart([])).toBe('1');
    const items = [{ ordinal: 5, displayLabel: '8' }, { ordinal: 6, displayLabel: null }];
    expect(suggestedStart(items)).toBe('9');
    for (const displayLabel of ['SP1', '12.5', '001']) {
      expect(suggestedStart([...items, { ordinal: 7, displayLabel }])).toBe('');
    }
  });

  it('maps lines to names without shifting blanks, trims the end and replaces every placeholder', () => {
    const paste = preview({ paste: true, names: ' A \r\n　\nC\rD\n \r', pattern: ' SP{n} ({n}) ' });
    expect(paste.errors).toEqual([]);
    expect(paste.rows).toEqual([
      { displayLabel: 'SP9 (9)', name: 'A' }, { displayLabel: 'SP10 (10)', name: null },
      { displayLabel: 'SP11 (11)', name: 'C' }, { displayLabel: 'SP12 (12)', name: 'D' }
    ]);
    expect(preview({ names: 'A\n\nC' }).rows.map(row => row.name))
      .toEqual(['A', null, 'C', null, null, null, null, null]);
    expect(preview({ to: '10', names: 'A\n\nC' }).errors[0].message).toBe(text.excess(3, 2));
  });

  it('bounds expansion, validates hidden rows and matches the viewer fallback', () => {
    expect(preview({ to: '208' }).rows).toHaveLength(200);
    expect(preview({ to: '209' }).errors[0].message).toBe(text.limit('201'));
    expect(preview({ to: '8' }).errors[0].message).toBe(text.reversed);
    expect(preview({ paste: true }).errors[0].message).toBe(text.empty);
    expect(preview({ pattern: 'SP' }).errors[0].message).toBe(text.missing);
    expect(preview({ from: '12.5' }).errors[0].message).toBe(text.positive);
    expect(previewEpisodes(range, [{ ordinal: 15, displayLabel: null }, { ordinal: 16, displayLabel: ' 16 ' }])
      .errors).toEqual([{ target: 'bulk-row-6', message: text.taken }, { target: 'bulk-row-7', message: text.taken }]);
  });

  it('counts code points before trimming and rejects controls and unpaired surrogates', () => {
    expect(preview({ to: '9', pattern: '🎞'.repeat(49) + '{n}', names: '🎬'.repeat(255) }).errors).toEqual([]);
    expect(preview({ pattern: ' '.repeat(50) + '{n}' }).errors[0].message).toBe(text.invalidLabel);
    for (const names of [' '.repeat(255) + 'X', 'A\t', '\ud800']) {
      expect(preview({ names }).errors[0].message).toBe(text.invalidName);
    }
  });
});
