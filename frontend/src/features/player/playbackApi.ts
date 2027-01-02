import { decodeVietsub, type Vietsub } from './subtitleApi';
import type { ApiClient, AuthenticationSnapshot } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';

/** `GET /episodes/{episodeId}/playback` (API contract `PlaybackInfo`). */
export interface PlaybackInfo {
  vietsub?: Vietsub | null;
  nextEpisode: { episodeId: string; displayLabel: string } | null;
  nextEpisodeUnavailable: boolean;
  episodeId: string;
  titleId: string;
  timelineId: string;
  videoAssetId: string;
  /** Same-origin path of the HLS playlist, for example `/hls/video-assets/{id}/master.m3u8`. */
  hlsManifestUrl: string;
  /** Where playback resumes, in whole seconds; 0 starts from the beginning (ADR-011 D11). */
  resumeSeconds: number;
  progressGeneration: number;
  activationGeneration: string;
  durationSeconds: number | null;
}

/** One progress save (API contract `ProgressRequest`); `durationSeconds` is ignored by the server and omitted. */
export interface ProgressSave {
  videoAssetId: string;
  currentSeconds: number;
  finished: boolean;
  progressGeneration: number;
  activationGeneration: string;
}

export class InvalidPlaybackResponseError extends Error {
  constructor() {
    super('Server returned invalid playback information');
    this.name = 'InvalidPlaybackResponseError';
  }
}

/**
 * Playback information for a visible episode. The API answers 404 EPISODE_NOT_FOUND for a missing or hidden
 * movie and 409 VIDEO_NOT_READY when the movie has no current READY asset.
 */
export async function fetchPlaybackInfo(
  client: ApiClient,
  episodeId: string,
  signal?: AbortSignal,
  identity?: AuthenticationSnapshot
): Promise<PlaybackInfo> {
  // With `identity`, the request belongs to that viewer and is never sent with another account's token.
  const response = await client.request<unknown>(`/episodes/${encodeURIComponent(episodeId)}/playback`, {
    authenticated: true,
    identity,
    signal
  });
  const playbackInfo = decodePlaybackInfo(response);
  if (!playbackInfo || playbackInfo.episodeId !== episodeId) {
    throw new InvalidPlaybackResponseError();
  }
  return playbackInfo;
}

/**
 * A regular save through the shared authentication recovery (ADR-011 D13). It is sent only while `identity`
 * is signed in, so a save of one viewer never lands in another account. The stored state is not needed.
 */
export async function saveProgress(
  client: ApiClient,
  episodeId: string,
  save: ProgressSave,
  identity: AuthenticationSnapshot
): Promise<void> {
  await client.request<unknown>(progressPath(episodeId), {
    method: 'PUT',
    authenticated: true,
    identity,
    json: save
  });
}

/** A best-effort save at page unload: `keepalive`, the current token, no refresh or retry (ADR-011 D13). */
export function saveProgressOnUnload(
  client: ApiClient,
  episodeId: string,
  save: ProgressSave,
  identity: AuthenticationSnapshot
): void {
  client.sendOnUnload(progressPath(episodeId), { method: 'PUT', json: save }, identity);
}

/** The same-origin path of an asset's HLS playlist (API contract `PlaybackInfo.hlsManifestUrl`). */
export function hlsManifestPath(videoAssetId: string): string {
  return `/hls/video-assets/${videoAssetId}/master.m3u8`;
}

function progressPath(episodeId: string): string {
  return `/episodes/${encodeURIComponent(episodeId)}/progress`;
}

export function decodePlaybackInfo(value: unknown): PlaybackInfo | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const resumeSeconds = candidate.resumeSeconds ?? 0;
  const durationSeconds = candidate.durationSeconds ?? null;
  const validResume = Number.isInteger(resumeSeconds) && (resumeSeconds as number) >= 0;
  const validDuration = durationSeconds === null || Number.isInteger(durationSeconds);
  const generation = candidate.progressGeneration;
  const activation = candidate.activationGeneration;
  if (!isCanonicalUuid(candidate.timelineId) || typeof activation !== 'string'
    || !/^[1-9][0-9]{0,18}$/.test(activation) || BigInt(activation) > 9223372036854775807n) return null;
  const next = candidate.nextEpisode;
  if (typeof candidate.nextEpisodeUnavailable !== 'boolean'
    || (next !== null && (candidate.nextEpisodeUnavailable || !next || typeof next !== 'object'
      || !('episodeId' in next) || !isCanonicalUuid(next.episodeId) || next.episodeId === candidate.episodeId
      || !('displayLabel' in next) || typeof next.displayLabel !== 'string'))) return null;
  if (!isCanonicalUuid(candidate.episodeId) || !isCanonicalUuid(candidate.titleId)
    || !isCanonicalUuid(candidate.videoAssetId)) {
    return null;
  }
  // The bearer token goes only to the same-origin HLS proxy of this asset (ADR-011 D3, D4).
  const validManifest = candidate.hlsManifestUrl === hlsManifestPath(candidate.videoAssetId);
  if (!validManifest || !validResume || !validDuration
    || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) {
    return null;
  }
  return {
    episodeId: candidate.episodeId,
    vietsub: decodeVietsub(candidate, candidate.videoAssetId),
    nextEpisode: next as PlaybackInfo['nextEpisode'],
    nextEpisodeUnavailable: candidate.nextEpisodeUnavailable,
    titleId: candidate.titleId,
    videoAssetId: candidate.videoAssetId,
    hlsManifestUrl: candidate.hlsManifestUrl as string,
    resumeSeconds: resumeSeconds as number,
    progressGeneration: generation,
    activationGeneration: activation,
    timelineId: candidate.timelineId,
    durationSeconds: durationSeconds as number | null
  };
}
