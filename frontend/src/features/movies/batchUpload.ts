import { createContext, useContext } from 'react';
import { ApiClient, ApiRequestError } from '../../lib/api/client';
import { batchText as t } from '../../strings/batch';
import { studio } from '../../strings/encodingStudio';
import { getAdminMovie, uploadMovieVideo } from './adminMoviesApi';
import { sameTarget, type BatchTitle, type Target } from './batchPlan';
import { getAdminEpisode } from './catalogAdminApi';
import { fetchQueue } from './encodingQueue';
import { checkVideoFile, classifyUploadFailure, uploadPercent } from './videoUpload';

export interface Transfer extends Target {
  phase: keyof typeof t.phase;
  detail?: string;
  requestId?: string | null;
  assetId?: string;
  percent?: number | null;
  reselect?: boolean;
}
export interface Batch {
  title: BatchTitle;
  origin: { returnTo: string; series: string | undefined };
  rows: Transfer[];
  state: 'running' | 'stopping' | 'paused' | 'finished';
}
export const batchPath = (id: string) => '/admin/titles/' + id + '/batch';
export interface Coordinator {
  batch: Batch | null;
  start(title: BatchTitle, rows: Target[], origin: Batch['origin']): void;
  stop(): void;
  clear(): void;
}
export const UploadContext = createContext<Coordinator | null>(null);
export const useCoordinator = () => useContext(UploadContext);

/** READY remains the catalog winner while another asset encodes. Exclude those targets before selection. */
export async function pendingReplacements(client: ApiClient, titleId: string, episodes: Target['episode'][],
  signal: AbortSignal) {
  const busy = new Set<string>();
  if (!episodes.some(episode => episode.currentReadyAssetId || episode.videoStatus === 'READY')) return busy;
  for (const status of ['QUEUED', 'PROCESSING', 'UPLOADED']) {
    const params = new URLSearchParams({ titleId, view: 'HISTORY', status, size: '100' });
    for (let page = 0; ; page++) {
      params.set('page', String(page));
      const result = await fetchQueue(client, params.toString(), signal);
      for (const row of result.items) busy.add(row.episodeId);
      if (!Number.isSafeInteger(result.page.totalPages)) throw new Error('Invalid queue pagination');
      if (page + 1 >= result.page.totalPages) break;
    }
  }
  return busy;
}

async function preflight(client: ApiClient, title: BatchTitle, { episode }: Target, signal: AbortSignal) {
  const movie = await getAdminMovie(client, title.id, signal);
  if (movie.id !== title.id || movie.contentType === 'MOVIE' || movie.contentType === 'UNKNOWN'
    || movie.partLabel !== title.partLabel
    || movie.slug !== title.slug || movie.title !== title.title) return studio.changed;
  const current = await getAdminEpisode(client, episode.id, signal);
  if (!sameTarget(episode, current)) return studio.changed;
  // A current READY can hide a pending replacement in the catalog projection.
  const params = new URLSearchParams({ titleId: title.id, episodeId: episode.id, view: 'HISTORY', size: '1' });
  const history = await fetchQueue(client, params.toString(), signal);
  if (history.counts.PROCESSING || history.counts.QUEUED || history.counts.UPLOADED) return t.busy;
  return null;
}

/** An upload body is sent once. Stop never interrupts a transfer already on the wire. */
export async function sendBatch(client: ApiClient, title: BatchTitle, rows: Target[], signal: AbortSignal,
  stopped: () => boolean, report: (index: number, progress: Partial<Transfer>) => void) {
  const identity = client.getAuthenticationSnapshot();
  const used = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (stopped() || signal.aborted) return false;
    const { episode, file } = row;
    const current = client.getAuthenticationSnapshot();
    if (!identity || current?.generation !== identity.generation || identity.userId !== current.userId
      || title.id !== episode.titleId || used.has(episode.id)) {
      report(index, { phase: 'blocked', detail: studio.changed });
      return false;
    }
    used.add(episode.id);
    const check = checkVideoFile(file);
    if (!check.valid) {
      report(index, { phase: 'blocked', detail: check.message });
      return false;
    }
    report(index, { phase: 'checking' });
    try {
      const problem = await preflight(client, title, row, signal);
      if (problem) {
        report(index, { phase: 'blocked', detail: problem });
        return false;
      }
    } catch (error) {
      const failure = classifyUploadFailure(error);
      report(index, { phase: 'blocked', detail: error instanceof ApiRequestError && error.status < 500
        ? failure.message : t.bad, requestId: failure.requestId });
      return false;
    }
    const active = client.getAuthenticationSnapshot();
    if (stopped() || signal.aborted || active?.generation !== identity.generation
      || identity.userId !== active.userId) {
      report(index, { phase: 'queued' });
      return false;
    }
    try {
      report(index, { phase: 'sending' });
      const { response } = await uploadMovieVideo(client, episode.id, file, check.declaredType, {
        signal,
        videoTargetRevision: episode.uploadTargetRevision,
        onProgress: (loaded, total) => report(index, { percent: uploadPercent(loaded, total) }),
        onBodySent: () => report(index, { phase: 'saving', percent: null })
      });
      if (!response || response.status !== 'QUEUED') {
        report(index, { phase: 'unknown', detail: studio.unknown });
        return false;
      }
      report(index, { phase: 'accepted', assetId: response.videoAssetId, percent: null });
    } catch (error) {
      const { kind, message, requestId } = classifyUploadFailure(error);
      report(index, { phase: kind === 'unknown' ? 'unknown' : 'failed', detail: message, requestId,
        reselect: kind === 'tooLarge', percent: null });
      return false;
    }
  }
  return true;
}
