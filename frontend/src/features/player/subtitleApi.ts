import { ApiRequestError, type ApiClient, type AuthenticationSnapshot } from '../../lib/api/client';
import { isCanonicalUuid } from '../../lib/uuid';
import { MAX_SUBTITLE_BYTES, parseCanonicalVtt } from './subtitleCues';

export interface SubtitleTrack {
  id: string;
  forced: boolean;
  byteLength: number;
  path: string;
}

export type Vietsub = { mode: 'HARD' | 'SIDECAR'; revision: string; tracks: SubtitleTrack[] };

export function decodeVietsub(value: Record<string, unknown>, asset: string): Vietsub | null {
  const { vietsubMode: mode, vietsubRevision: revision, subtitles } = value;
  if (!isCanonicalUuid(asset) || (mode !== 'HARD' && mode !== 'SIDECAR') || typeof revision !== 'string' || revision.length > 19
    || !/^[1-9][0-9]*$/.test(revision) || !Array.isArray(subtitles)) return null;
  if (mode === 'HARD') return subtitles.length === 0 ? { mode, revision, tracks: [] } : null;
  if (subtitles.length < 1 || subtitles.length > 2) return null;
  const tracks: SubtitleTrack[] = [];
  for (const track of subtitles) {
    if (!track || !isCanonicalUuid(track.id) || track.language !== 'vi'
      || typeof track.label !== 'string' || !track.label || [...track.label].length > 64
      || typeof track.forced !== 'boolean' || typeof track.default !== 'boolean' || (track.forced && track.default)
      || !Number.isInteger(track.byteLength) || track.byteLength < 1 || track.byteLength > MAX_SUBTITLE_BYTES
      || track.path !== `/video-assets/${asset}/subtitles/${revision}/${track.id}`
      || tracks.some(other => other.id === track.id || other.forced === track.forced)) return null;
    tracks.push({ id: track.id, forced: track.forced, byteLength: track.byteLength, path: track.path });
  }
  if (tracks.every(track => track.forced)) return null;
  return { mode, revision, tracks };
}

export interface SubtitleLoadBudget {
  remaining: number;
  recoveryUsed: boolean;
  deadline: number;
}

export function subtitleLoadBudget(): SubtitleLoadBudget {
  return { remaining: 2, recoveryUsed: false, deadline: performance.now() + 10_000 };
}

export async function readSubtitle(
  client: ApiClient,
  track: SubtitleTrack,
  identity: AuthenticationSnapshot,
  signal: AbortSignal,
  budget: SubtitleLoadBudget,
  durationSeconds?: number | null
) {
  for (;;) {
    signal.throwIfAborted();
    const timeoutMs = budget.deadline - performance.now();
    if (budget.remaining < 1 || timeoutMs <= 0) throw new Error('Subtitle read deadline exceeded');
    try {
      const bytes = await client.readBounded(track.path, {
        identity, signal, timeoutMs, limit: MAX_SUBTITLE_BYTES,
        length: track.byteLength, requireLength: true, mediaType: 'text/vtt', budget
      });
      return parseCanonicalVtt(bytes, durationSeconds);
    } catch (error) {
      // A failed refresh is not a transient GET failure. Only an explicit retry gets a new budget.
      const transient = error instanceof TypeError || (error instanceof ApiRequestError && error.status >= 500);
      if (!transient || budget.recoveryUsed || budget.remaining < 1 || budget.deadline - performance.now() <= 500) {
        throw error;
      }
      await retryDelay(signal);
    }
  }
}

function retryDelay(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 500);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
