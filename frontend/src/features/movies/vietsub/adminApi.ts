import { vietnameseStrings } from '../../../strings/vi';
import { ApiRequestError, AuthenticationSupersededError, type ApiClient, type AuthenticationSnapshot } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import type { HlsAuthenticationFailure } from '../../player/hlsAuthentication';
import { readSubtitle, subtitleLoadBudget, type SubtitleTrack } from '../../player/subtitleApi';
import type { SubtitleCue } from '../../player/subtitleCues';
import type { AdminEpisode } from '../catalogAdminApi';

const t = vietnameseStrings.vietsubAdmin;

export interface Binding {
  titleId: string;
  episodeId: string;
  ordinal: number;
  attempt: string;
  setRevision: string;
  reviewRevision: string;
  activationGeneration: string;
}

interface ManagedTrack {
  id: string;
  label: string;
  forced: boolean;
  byteLength: number;
  rightsRootId: string;
  blockedReason: 'HARD_OVERLAY' | 'RIGHTS_REVOKED' | null;
}

interface Track extends SubtitleTrack {
  label: string;
}

export interface DecisionSnapshot extends Binding {
  videoAssetId: string;
  status: 'PENDING' | 'APPROVED' | 'REVOKED';
}

export interface Snapshot extends DecisionSnapshot {
  tracks: Track[];
  managed: ManagedTrack[];
  hardCleanupRequired: boolean;
  durationSeconds: number;
  hlsManifestUrl: string;
}

export interface Timeline {
  dialogue: SubtitleCue[];
  signs: SubtitleCue[];
}

export function binding(snapshot: Binding) {
  const { titleId, episodeId, ordinal, attempt, setRevision, reviewRevision } = snapshot;
  return { titleId, episodeId, ordinal, attempt, setRevision, reviewRevision,
    expectedActivationGeneration: snapshot.activationGeneration };
}

export function unchanged(a: DecisionSnapshot, b: DecisionSnapshot) {
  return a.videoAssetId === b.videoAssetId && JSON.stringify(binding(a)) === JSON.stringify(binding(b));
}

export class StaleMapping extends Error {}

function validGeneration(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

/** ADR-019 D1. A withdrawal needs the current decision, even if Preview cannot resolve a playable end. */
export async function readDecision(
  client: ApiClient, identity: AuthenticationSnapshot, episode: AdminEpisode, signal: AbortSignal
): Promise<DecisionSnapshot> {
  const asset = episode.currentReadyAssetId;
  if (!isCanonicalUuid(asset)) throw new StaleMapping();
  const review = await client.request<DecisionSnapshot>(`/admin/video-assets/${asset}/vietsub-review`, {
    authenticated: true, identity, signal, cache: 'no-store'
  });
  // A failed master can leave an opaque binding such as READY:1. Echo it exactly for REVOKE.
  if (!validGeneration(review.activationGeneration) || review.videoAssetId !== asset
    || review.episodeId !== episode.id || review.titleId !== episode.titleId
    || review.ordinal !== episode.ordinal || !['APPROVED', 'REVOKED', 'PENDING'].includes(review.status)
    || typeof review.attempt !== 'string' || !review.attempt.trim() || !/^(0|[1-9]\d*)$/.test(review.setRevision)
    || !/^(0|[1-9]\d*)$/.test(review.reviewRevision)) throw new StaleMapping();
  return review;
}

// A failed refresh can stop the media load without ending the Admin session.
export function previewStop(status: number | undefined, failure: HlsAuthenticationFailure | null, fatal: boolean) {
  if (status === 403) return 403;
  if (failure === 'superseded' || failure === 'sessionEnded') return 401;
  if (failure === 'unavailable') return 'media';
  if (status === 401) return 401;
  return fatal || status === 404 ? 'media' : undefined;
}

export function canCheckDecision(error: unknown) {
  return !(error instanceof AuthenticationSupersededError
    || (error instanceof ApiRequestError && [401, 403].includes(error.status)));
}

// Denial stops the run immediately. Other failures must not mask a later denial or stale binding.
async function previewReads<T>(reads: Promise<T>[]): Promise<T[]> {
  const results = await Promise.all(reads.map(read => read.then(
    value => ({ value }),
    (error: unknown) => {
      if (!canCheckDecision(error)) throw error;
      return { error };
    }
  )));
  for (const result of results) {
    if ('error' in result && conflict(result.error)) throw result.error;
  }
  return results.map(result => {
    if ('error' in result) throw result.error;
    return result.value;
  });
}

export async function readSnapshot(
  client: ApiClient, identity: AuthenticationSnapshot, episode: AdminEpisode, signal: AbortSignal
): Promise<Snapshot> {
  const asset = episode.currentReadyAssetId;
  if (!isCanonicalUuid(asset)) throw new StaleMapping();
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  const get = (suffix: string) => client.request<Snapshot>(`/admin/video-assets/${asset}/${suffix}`, {
    authenticated: true, identity, signal: bounded, cache: 'no-store'
  });
  const [list, review, preview] = await previewReads([get('subtitles'), get('vietsub-review'), get('preview')]);
  const inventory = list as unknown as {
    tracks: ManagedTrack[];
    previewTrackIds: string[];
    hardCleanupRequired: boolean;
  };
  const current = { ...preview, ordinal: list.ordinal, status: review.status,
    managed: inventory.tracks, hardCleanupRequired: inventory.hardCleanupRequired };
  if (!validGeneration(current.activationGeneration) || !Array.isArray(inventory.previewTrackIds)
    || typeof current.hardCleanupRequired !== 'boolean' || !Array.isArray(current.managed) || current.managed.length > 2
    || current.managed.some(track => !isCanonicalUuid(track.id) || !isCanonicalUuid(track.rightsRootId)
      || ![null, 'HARD_OVERLAY', 'RIGHTS_REVOKED'].includes(track.blockedReason)
      || (track.blockedReason === null) !== inventory.previewTrackIds.includes(track.id))
    || (current.hardCleanupRequired && inventory.previewTrackIds.length > 0)) throw new StaleMapping();
  if ((episode.activationGeneration !== undefined && episode.activationGeneration !== current.activationGeneration)
    || current.titleId !== episode.titleId || current.episodeId !== episode.id || current.ordinal !== episode.ordinal
    || current.videoAssetId !== asset || !unchanged(current, list) || !unchanged(current, review)
    || !/^[1-9]\d*$/.test(current.attempt) || !/^(0|[1-9]\d*)$/.test(current.setRevision)
    || !/^(0|[1-9]\d*)$/.test(current.reviewRevision) || !(current.durationSeconds > 0)
    || current.hlsManifestUrl !== `/hls/admin/video-assets/${asset}/master.m3u8`
    || current.tracks.length !== inventory.previewTrackIds.length || current.tracks.length > 2
    || new Set(current.tracks.map(track => track.forced)).size !== current.tracks.length) throw new StaleMapping();
  for (const track of current.tracks) {
    const path = `/admin/video-assets/${asset}/subtitles/preview/${current.setRevision}/${track.id}`;
    if (!isCanonicalUuid(track.id) || track.path !== path || typeof track.forced !== 'boolean'
      || !Number.isSafeInteger(track.byteLength) || track.byteLength <= 0
      || !inventory.previewTrackIds.includes(track.id)
      || !current.managed.some(item => item.id === track.id && item.forced === track.forced)) {
      throw new StaleMapping();
    }
  }
  return current;
}

export async function readTimeline(
  client: ApiClient, identity: AuthenticationSnapshot, snapshot: Snapshot, signal: AbortSignal
): Promise<Timeline> {
  const timeline: Timeline = { signs: [], dialogue: [] };
  await previewReads(snapshot.tracks.map(async track => {
    timeline[track.forced ? 'signs' : 'dialogue'] = await readSubtitle(
      client, track, identity, signal, subtitleLoadBudget(), snapshot.durationSeconds
    );
  }));
  return timeline;
}

export interface Sample {
  startMs: number;
  endMs: number;
  disposition: string;
}

export type ReviewCheck = { point: 'START' | 'MIDDLE' | 'END'; sampleIndex: number }
  | { point: 'AFTER_OP' | 'AFTER_ED'; sampleIndex: number; boundaryMs: number }
  | { point: 'AFTER_OP' | 'AFTER_ED'; notApplicableReason: string };

export interface Approval {
  checks: ReviewCheck[];
  decision: 'APPROVE';
  mode: 'HARD' | 'SIDECAR';
  rightsReference: string;
  cutIdentity: string;
  qaScope: string;
  samples: Sample[];
  sourceMethods: string[];
  flagDispositions: string[];
  aiAttested: boolean;
  hardsubConfirmed: boolean;
}

type Decision = Approval | { decision: 'REVOKE'; reason: string; scope: 'ASSET' | 'SHARED_RIGHTS'; rightsRootIds?: string[] };

export function withdrawal(reason: string, roots: string[] = []): Decision {
  return roots.length ? { decision: 'REVOKE', reason, scope: 'SHARED_RIGHTS', rightsRootIds: roots }
    : { decision: 'REVOKE', reason, scope: 'ASSET' };
}

export type Change =
  | { kind: 'upload'; file: File; forced: boolean; rightsNote: string }
  | { kind: 'delete'; id: string }
  | { kind: 'offset'; delta: number }
  | { kind: 'decision'; value: Approval };

/** Nginx limits a review PUT to 1 MiB, including the revision binding and JSON escaping. */
export function fitsReviewBody(snapshot: Binding, value: Decision) {
  return new TextEncoder().encode(JSON.stringify({ ...binding(snapshot), ...value })).length <= 1_048_576;
}

export async function revokeDecision(
  client: ApiClient, identity: AuthenticationSnapshot, episode: AdminEpisode, expected: DecisionSnapshot,
  reason: string, signal: AbortSignal, roots: string[] = []
) {
  const current = await readDecision(client, identity, episode, signal);
  if (!unchanged(expected, current) || (current.status !== 'APPROVED' && roots.length === 0)) throw new StaleMapping();
  const result = await client.request<DecisionSnapshot>(`/admin/video-assets/${current.videoAssetId}/vietsub-review`, {
    authenticated: true, identity, signal, method: 'PUT', json: { ...binding(current), ...withdrawal(reason, roots) }
  });
  const revoked = { ...current, reviewRevision: String(BigInt(current.reviewRevision) + 1n) };
  if (result.status !== 'REVOKED' || !unchanged(revoked, result)) throw new StaleMapping();
  const confirmed = await readDecision(client, identity, episode, signal);
  if (confirmed.status !== 'REVOKED' || !unchanged(revoked, confirmed)) throw new StaleMapping();
}

export async function writeChange(
  client: ApiClient, identity: AuthenticationSnapshot, snapshot: Snapshot, change: Change, signal: AbortSignal
) {
  const base = `/admin/video-assets/${snapshot.videoAssetId}`;
  const expected = binding(snapshot);
  const options = { authenticated: true, identity, signal };
  switch (change.kind) {
    case 'upload': {
      const { file, forced, rightsNote } = change;
      const existing = snapshot.managed.find(track => track.forced === forced);
      const sourceFormat = /\.srt$/i.test(file.name) ? 'SRT' : 'VTT';
      const body = new FormData();
      body.set('metadata', JSON.stringify({
        ...expected, language: 'vi', label: forced ? t.signs : t.vietnamese, forced,
        default: !forced, sourceFormat, rightsNote
      }));
      body.set('file', file, 'vi.' + sourceFormat.toLowerCase());
      const current = client.getAuthenticationSnapshot();
      if (!current || current.userId !== identity.userId || current.generation !== identity.generation) {
        throw new StaleMapping();
      }
      return client.upload(base + '/subtitles' + (existing ? '/' + existing.id : ''), body, {
        method: existing ? 'PUT' : 'POST', signal, timeoutMs: 20_000
      });
    }
    case 'delete': {
      const query = new URLSearchParams({ ...expected, ordinal: String(expected.ordinal) });
      return client.request(`${base}/subtitles/${change.id}?${query}`, { ...options, method: 'DELETE' });
    }
    case 'offset':
      return client.request<Snapshot>(base + '/subtitles/offset', {
        ...options, method: 'PUT', json: { ...expected, offsetMs: change.delta }
      });
    case 'decision':
      return client.request(base + '/vietsub-review', {
        ...options, method: 'PUT', json: { ...expected, ...change.value }
      });
  }
}

export function conflict(error: unknown) {
  return error instanceof StaleMapping || (error instanceof ApiRequestError && [404, 409].includes(error.status));
}
