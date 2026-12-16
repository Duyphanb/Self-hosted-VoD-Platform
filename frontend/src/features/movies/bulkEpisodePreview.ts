import { vietnameseStrings as strings } from '../../strings/vi';
import type { AdminEpisode } from './catalogAdminApi';
import { trimCatalogText } from './movieFormModel';

const text = strings.bulk;
type Existing = Pick<AdminEpisode, 'displayLabel' | 'ordinal'>;
export type BulkDraft = { paste: boolean; from: string; to: string; pattern: string; names: string };
export type PreviewError = { target: string; message: string };
export type BulkRow = { displayLabel: string; name: string | null };

const labelOf = (entry: Existing) => trimCatalogText(entry.displayLabel ?? String(entry.ordinal));
const positive = (value: string) => /^\d+$/.test(value) && value.length <= 50 && BigInt(value) > 0n;

export function suggestedStart(items: Existing[]) {
  let max = 0n;
  for (const entry of items) {
    const label = labelOf(entry);
    if (!positive(label) || label.startsWith('0')) return '';
    if (BigInt(label) > max) max = BigInt(label);
  }
  return String(max + 1n);
}

function invalid(value: string, limit: number) {
  return [...value].length > limit || /[\p{Cc}\p{Cs}]/u.test(value) || !trimCatalogText(value);
}

export function previewEpisodes(draft: BulkDraft, items: Existing[]) {
  const errors: PreviewError[] = [];
  const rows: BulkRow[] = [];
  const highest = items.reduce((max, item) => Math.max(max, item.ordinal), 0);
  const lines = draft.names.split(/\r\n?|\n/).map(line => /^\p{Z}*$/u.test(line) ? null : line);
  while (lines.length && lines[lines.length - 1] === null) lines.pop();
  if (!positive(draft.from)) errors.push({ target: 'bulk-from', message: text.positive });
  if (!draft.paste && !positive(draft.to)) errors.push({ target: 'bulk-to', message: text.positive });
  if (draft.paste && !lines.length) errors.push({ target: 'bulk-names', message: text.empty });
  if (!draft.pattern.includes('{n}')) errors.push({ target: 'bulk-pattern', message: text.missing });
  if (errors.length) return { errors, rows, highest };
  const from = BigInt(draft.from);
  const count = draft.paste ? BigInt(lines.length) : BigInt(draft.to) - from + 1n;
  if (count <= 0n) errors.push({ target: 'bulk-to', message: text.reversed });
  if (count > 200n) {
    errors.push({ target: draft.paste ? 'bulk-names' : 'bulk-to', message: text.limit(String(count)) });
  }
  if (errors.length) return { errors, rows, highest };
  if (lines.length > count) {
    errors.push({ target: 'bulk-names', message: text.excess(lines.length, Number(count)) });
  }
  const existing = new Set(items.map(labelOf));
  const labels = new Set<string>();
  for (let i = 0; i < count; i++) {
    const raw = draft.pattern.replace(/\{n\}/g, String(from + BigInt(i)));
    const label = trimCatalogText(raw);
    const name = lines[i] ?? null;
    const target = `bulk-row-${i}`;
    if (invalid(raw, 50)) errors.push({ target, message: text.invalidLabel });
    else if (existing.has(label)) errors.push({ target, message: text.taken });
    else if (labels.has(label)) errors.push({ target, message: text.duplicate });
    if (name !== null && invalid(name, 255)) errors.push({ target, message: text.invalidName });
    if (highest + i + 1 > 2147483647) errors.push({ target, message: text.overflow });
    labels.add(label);
    rows.push({ displayLabel: label, name: name === null ? null : trimCatalogText(name) });
  }
  return { errors, rows, highest };
}
