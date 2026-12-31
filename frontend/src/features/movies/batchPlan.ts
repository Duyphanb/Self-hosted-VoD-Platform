import { batchText as t } from '../../strings/batch';
import { studio } from '../../strings/encodingStudio';
import { isCanonicalUuid } from '../../lib/uuid';
import type { AdminEpisode } from './catalogAdminApi';
import { checkVideoFile } from './videoUpload';

export interface Basis { mode: 'part' | 'whole' | 'manual'; season: string; first: string }
export const initialBasis: Basis = { mode: 'part', season: '', first: '' };
export interface Match {
  file: File;
  episodeId: string;
  manual: boolean;
  excluded: boolean;
  selected: boolean;
}
export interface Target { file: File; episode: AdminEpisode }
export interface BatchTitle { id: string; title: string; partLabel?: string | null; slug: string }

function suggestion(file: File, episodes: AdminEpisode[], basis: Basis) {
  if (basis.mode === 'manual') return '';
  const stem = file.name.replace(/\.[^.]+$/, '').trim();
  // Deliberately refuse embedded numbers, dates, releases, ranges and special labels.
  const match = /^(?:s(\d{1,2}))?(?:e(?:p)?|tập\s*)?(\d{1,3})$/iu.exec(stem);
  if (!match || !Number(match[2])) return '';
  let label = Number(match[2]);
  if (basis.mode === 'part' && match[1]) return '';
  if (basis.mode === 'whole') {
    if (!/^[1-9]\d{0,2}$/.test(basis.first) || !/^[1-9]\d?$/.test(basis.season)
      || Number(match[1]) !== Number(basis.season)) return '';
    label -= Number(basis.first) - 1;
  }
  const candidates = episodes.filter(({ displayLabel }) =>
    displayLabel && /^\d+$/.test(displayLabel) && Number(displayLabel) === label);
  return label > 0 && candidates.length === 1 ? candidates[0].id : '';
}

export function suggest(files: File[], episodes: AdminEpisode[], basis: Basis): Match[] {
  return files.map(file => ({ file, episodeId: suggestion(file, episodes, basis),
    selected: false, excluded: false, manual: false }));
}

export function evaluate(matches: Match[], title: BatchTitle, episodes: AdminEpisode[],
  busy: ReadonlySet<string> = new Set()) {
  const byId = new Map(episodes.map(item => [item.id, item]));
  const count = new Map<string, number>();
  for (const { episodeId, excluded } of matches) {
    if (!excluded && episodeId) count.set(episodeId, (count.get(episodeId) ?? 0) + 1);
  }
  return matches.map(match => {
    const file = checkVideoFile(match.file);
    const episode = byId.get(match.episodeId);
    const issue = match.excluded ? null : !file.valid ? file.message : !match.episodeId ? t.mismatch
      : !episode || episode.titleId !== title.id || !isCanonicalUuid(episode.id) ? t.noTarget
      : count.get(episode.id) !== 1 ? t.duplicate : episode.status !== 'DRAFT' ? studio.episodeWithdraw
      : busy.has(episode.id) || ['UPLOADED', 'QUEUED', 'PROCESSING'].includes(episode.videoStatus ?? '')
        ? t.busy : null;
    return { ...match, issue, episode, eligible: !issue && !match.excluded && !!episode };
  });
}

export function plan(rows: ReturnType<typeof evaluate>): Target[] {
  return rows.flatMap(({ file, episode, eligible, selected }) =>
    eligible && selected && episode ? [{ file, episode }] : [])
    .sort((a, b) => a.episode.ordinal - b.episode.ordinal);
}

export function sameTarget(old: AdminEpisode, row: AdminEpisode) {
  return typeof old.uploadTargetRevision === 'string' && /^[0-9a-f]{64}$/.test(old.uploadTargetRevision)
    && old.uploadTargetRevision === row.uploadTargetRevision
    && old.id === row.id && old.titleId === row.titleId && old.ordinal === row.ordinal
    && old.name === row.name && old.displayLabel === row.displayLabel && row.status === 'DRAFT'
    && row.currentReadyAssetId === old.currentReadyAssetId && row.videoStatus === old.videoStatus;
}
