import type { Snapshot } from './adminApi';
import type { AdminEpisode } from '../catalogAdminApi';

export interface Row {
  file: File;
  episodeId: string;
  forced: boolean;
  hint: string;
  result?: string;
  preview?: Snapshot;
  cut?: string;
}

export function matchFile(file: File, season: number, episodes: AdminEpisode[]): Row {
  const name = file.name.replace(/\.(srt|vtt)$/i, '');
  const tag = /^(?:.*?[ ._-])?S(\d{1,3})E(\d{1,3})(?:[ ._-](?:vi|forced|vietnamese))*$/i.exec(name);
  const bare = /^\d{1,3}$/.test(name);
  const ordinal = bare ? Number(name) : Number(tag?.[2]);
  const prefix = name.slice(0, name.search(/S\d+E\d+/i));
  const ambiguous = /S\d+E\d+.*S\d+E\d+/i.test(name)
    || /(?:^|[^a-z0-9])(?:(?:SP|OVA|special)\d*|[SE]\d+|\d+\s*[-–]\s*\d+)(?![a-z0-9])/i.test(prefix);
  const mapped = Number.isInteger(season) && season > 0 && season <= 999
    && (bare || (Number(tag?.[1]) === season && !ambiguous));
  const candidate = mapped && episodes.find(item => item.ordinal === ordinal);
  const special = candidate && /^(?:SP|OVA|Special|Đặc biệt)/i.test(candidate.displayLabel ?? '');
  return {
    file, forced: /(?:^|[ ._-])forced(?:$|[ ._-])/i.test(name),
    hint: tag ? `S${tag[1]}E${tag[2]}` : bare ? name : '—',
    episodeId: candidate && !special ? candidate.id : ''
  };
}

export function duplicate(row: Row, rows: Row[]) {
  return !!row.episodeId && rows.some(other => other !== row && other.episodeId === row.episodeId
    && other.forced === row.forced);
}

export function missingDialogue(rows: Row[], episodes: AdminEpisode[]) {
  const mapped = new Set(rows.filter(row => !row.forced).map(row => row.episodeId));
  return episodes.filter(item => !mapped.has(item.id)).map(item => item.ordinal);
}
