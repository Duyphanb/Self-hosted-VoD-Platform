import { ApiClient, ApiRequestError, AuthenticationSupersededError } from '../../lib/api/client';
import type { PageMeta } from '../../lib/api/types';
import { isCanonicalUuid } from '../../lib/uuid';
import { decodeVideoAssetStatusResponse } from './adminMoviesApi';

export const queuePath = '/admin/encoding-queue';
export const queueLink = (titleId: string, episodeId?: string) =>
  '/admin/queue?' + new URLSearchParams({ titleId, ...(episodeId ? { episodeId } : {}) });

export const statuses = ['UPLOADED', 'QUEUED', 'PROCESSING', 'READY', 'FAILED', 'CANCELLED'] as const;
export const priorities = ['HIGH', 'NORMAL', 'LOW'] as const;
type Priority = typeof priorities[number];
type Status = typeof statuses[number];
export interface QueueItem {
  id: string;
  titleId: string;
  titleName: string;
  partLabel: string | null;
  episodeId: string;
  episodeLabel: string | null;
  ordinal: number;
  status: Status;
  phase: 'WAITING' | 'DISPATCHED' | 'RUNNING' | 'STOPPING' | 'RECONCILING' | Status;
  reasons: ('HELD' | 'QUEUE_PAUSED' | 'DISK_PAUSED' | 'BACKUP_BLOCKED' | 'WRITER_UNKNOWN' | 'DRAFT_REQUIRED')[];
  retryEligible: boolean;
  superseded: boolean;
  newest: boolean;
  current: boolean;
  draftRequired: boolean;
  jobId: string | null;
  revision: number | null;
  attempt: number | null;
  priority: Priority | null;
  effectivePriority: Priority | null;
  held: boolean;
  eligibleSeconds: number | null;
  rank: number | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt: string | null;
  stopRequestedAt: string | null;
}
export interface QueuePage {
  page: PageMeta;
  items: QueueItem[];
  paused: boolean;
  diskPaused: boolean;
  backupBlocked: boolean;
  writerUnknown: boolean;
  revision: number;
  counts: Partial<Record<Status, number>>;
}
export type Control = { kind: 'gate'; paused: boolean; revision: number }
  | { kind: 'job'; item: QueueItem; action: 'CANCEL' | 'HOLD' | 'RELEASE' | 'PRIORITY'; priority?: Priority }
  | { kind: 'retry'; items: QueueItem[] };

export const canRetry = (row: QueueItem) => row.status === 'FAILED' && row.retryEligible === true
  && row.newest === true && row.draftRequired === false && !row.superseded && isCanonicalUuid(row.jobId);

export async function fetchQueue(client: ApiClient, query: string, signal?: AbortSignal) {
  const page = await client.request<QueuePage>(queuePath + '?' + query, { authenticated: true, signal });
  if (!page?.counts || !Number.isSafeInteger(page.revision) || !page.page || !Array.isArray(page.items)
    || page.items.some(row => !isCanonicalUuid(row.id) || !isCanonicalUuid(row.titleId)
      || !isCanonicalUuid(row.episodeId) || !statuses.includes(row.status)
      || (row.jobId != null && (!isCanonicalUuid(row.jobId) || !Number.isSafeInteger(row.revision)))
      || !Array.isArray(row.reasons))) throw new Error('Invalid queue');
  return page;
}

export type Outcome = 'ACCEPTED' | 'APPLIED' | 'STOPPING' | 'CONFLICT' | 'DRAFT_REQUIRED' | 'MISSING' | 'AUTH'
  | 'UNKNOWN' | 'BLOCKED' | 'UNSENT';
export interface Result { item?: QueueItem; outcome: Outcome; requestId?: string | null }

function rejected(error: unknown, item?: QueueItem): Result {
  if (error instanceof AuthenticationSupersededError) return { item, outcome: 'AUTH' };
  const status = error instanceof ApiRequestError ? error.status : 0;
  if (status === 409 && error instanceof ApiRequestError && error.apiError?.code === 'VIDEO_DRAFT_REQUIRED') {
    return { item, outcome: 'DRAFT_REQUIRED', requestId: error.apiError.requestId };
  }
  const outcome = status === 401 || status === 403 ? 'AUTH' : status === 409 ? 'CONFLICT'
    : status === 404 ? 'MISSING' : status === 400 ? 'BLOCKED' : 'UNKNOWN';
  return { item, outcome, requestId: error instanceof ApiRequestError ? error.apiError?.requestId : null };
}

export async function applyControl(client: ApiClient, command: Control, signal: AbortSignal): Promise<Result[]> {
  const identity = client.getAuthenticationSnapshot();
  if (!identity) return [{ outcome: 'AUTH' }];
  const options = { identity, authenticated: true, singleAttempt: true, signal };
  if (command.kind !== 'retry') {
    const item = command.kind === 'job' ? command.item : undefined;
    const path = command.kind === 'gate' ? queuePath : queuePath + '/jobs/' + command.item.jobId;
    const json = command.kind === 'gate' ? { paused: command.paused, revision: command.revision }
      : { action: command.action, revision: command.item.revision, priority: command.priority };
    try {
      const result = await client.request<{ phase: string; revision: number }>(path, { ...options, method: 'PUT', json });
      if (!result?.phase || result.revision !== Number(json.revision) + 1) return [{ item, outcome: 'UNKNOWN' }];
      return [{ item, outcome: result.phase === 'STOPPING' ? 'STOPPING' : 'APPLIED' }];
    } catch (error) {
      return [rejected(error, item)];
    }
  }
  const results: Result[] = [];
  let halted = false;
  for (const item of command.items) {
    if (halted || signal.aborted || !canRetry(item)) {
      results.push({ item, outcome: 'UNSENT' });
      continue;
    }
    try {
      const result = decodeVideoAssetStatusResponse(await client.request<unknown>(
        `/admin/video-assets/${item.id}/retry`, { ...options, method: 'POST', expectedStatus: 202 }
      ));
      if (result?.videoAssetId !== item.id || result.status !== 'QUEUED') throw new Error('Unconfirmed retry');
      results.push({ item, outcome: 'ACCEPTED' });
    } catch (error) {
      const failure = rejected(error, item);
      results.push(failure);
      halted = !['CONFLICT', 'DRAFT_REQUIRED', 'MISSING'].includes(failure.outcome);
    }
  }
  return results;
}
