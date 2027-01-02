import { ApiRequestError, type ApiClient, type AuthenticationSnapshot } from '../../../lib/api/client';
import { isCanonicalUuid } from '../../../lib/uuid';
import type { AdminEpisode, SourceStream } from '../catalogAdminApi';
import { lostAccess, ReleaseApi, StaleInventory } from '../release/releaseApi';
import { validTimes, type Chapter, type MarkerTimes } from './times';

type Cut = { titleId: string; episodeId: string; videoAssetId: string; attempt: string; activationGeneration: string };
interface Binding { attempt: string; activationGeneration: string; revision: string }
interface Identity extends Cut { orderVersion: string; revision: string }
type Draft = Binding & MarkerTimes;
export type Write = 'save' | 'confirm' | 'discard';
export type Status = 'FOUND' | 'UNAVAILABLE' | 'NONE' | 'LIMIT' | 'TIMEOUT' | 'INVALID' | 'UNMAPPED';
export interface MarkerState extends Identity {
  playableEndMs?: number;
  active: boolean;
  timelineId?: string;
  origin?: 'OWN' | 'CARRIED';
  sourceStreams: SourceStream[];
  chapterCandidates?: { status: Status; chapters: Chapter[] };
  draft?: Draft;
  confirmedRevision: string;
  confirmed?: MarkerTimes & { revision: string };
}

export function timing({ opening, ending, chapters }: MarkerTimes): MarkerTimes {
  return { opening, ending, chapters };
}

function binding({ attempt, activationGeneration, revision }: Identity): Binding {
  return { attempt, activationGeneration, revision };
}

function identity(state: MarkerState): Identity {
  const { titleId, episodeId, orderVersion, videoAssetId } = state;
  return { titleId, episodeId, orderVersion, videoAssetId, ...binding(state) };
}

function sameCut(a: Cut, b: Cut) {
  return a.videoAssetId === b.videoAssetId && a.episodeId === b.episodeId && a.titleId === b.titleId
    && a.activationGeneration === b.activationGeneration && a.attempt === b.attempt;
}

function version(value: unknown) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

function checked(state: MarkerState, cut: Cut) {
  const end = state.playableEndMs ?? Number.MAX_SAFE_INTEGER;
  if (!sameCut(state, cut) || ![state.revision, state.orderVersion, state.confirmedRevision,
    state.activationGeneration, state.attempt].every(version) || !Number.isSafeInteger(end) || end <= 0
    || state.attempt === '0' || typeof state.active !== 'boolean' || !Array.isArray(state.sourceStreams)
    || BigInt(state.confirmedRevision) > BigInt(state.revision)
    || (state.confirmed ? state.confirmedRevision === '0' || !['OWN', 'CARRIED'].includes(state.origin ?? '')
      : state.origin !== undefined)
    || (state.draft && (state.draft.revision !== state.revision || state.draft.attempt !== state.attempt
      || state.draft.activationGeneration !== state.activationGeneration || !validTimes(timing(state.draft), end)))
    || (state.confirmed && (state.confirmed.revision !== state.confirmedRevision
      || !validTimes(timing(state.confirmed), end)))
    || (state.chapterCandidates && (!validTimes({ chapters: state.chapterCandidates.chapters }, end)
      || (state.chapterCandidates.status === 'FOUND') !== (state.chapterCandidates.chapters.length > 0)))) {
    throw new StaleInventory();
  }
  return state;
}

export function equalTimes(a?: MarkerTimes, b?: MarkerTimes) {
  if (!a || !b) return a === b;
  return a.opening?.startMs === b.opening?.startMs && a.opening?.endMs === b.opening?.endMs
    && a.ending?.startMs === b.ending?.startMs && a.ending?.endMs === b.ending?.endMs
    && a.chapters.length === b.chapters.length
    && a.chapters.every((c, i) => b.chapters[i].timeMs === c.timeMs && b.chapters[i].label === c.label);
}

export interface Plan {
  source: Identity;
  target: Identity;
  offsetMs: number;
  preview: MarkerTimes;
}

export class MarkerApi {
  private readonly releases: ReleaseApi;
  constructor(private readonly client: ApiClient, private readonly auth: AuthenticationSnapshot,
    private readonly signal: AbortSignal) {
    this.releases = new ReleaseApi(client, auth, signal);
  }

  inventory(episode: AdminEpisode) {
    return this.releases.inventory(episode, false);
  }

  private async request<T>(asset: string, action = '', json?: unknown): Promise<T> {
    this.releases.check();
    if (!isCanonicalUuid(asset)) throw new StaleInventory();
    const response = await this.client.request<T>('/admin/video-assets/' + asset + '/markers' + action, {
      authenticated: true, identity: this.auth, cache: 'no-store', expectedStatus: 200,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(25000)]),
      ...(json ? { method: action ? 'POST' : 'PUT', singleAttempt: true, json } : {})
    });
    this.releases.check();
    return response;
  }

  async read(cut: Cut) {
    return checked(await this.request<MarkerState>(cut.videoAssetId), cut);
  }

  async plan(source: MarkerState, episode: AdminEpisode, asset: string, offsetMs: number): Promise<Plan> {
    if (!source.confirmed || source.titleId !== episode.titleId || source.videoAssetId === asset
      || !Number.isSafeInteger(offsetMs)) throw new StaleInventory();
    const target = await this.request<MarkerState>(asset);
    checked(target, { ...target, videoAssetId: asset, titleId: source.titleId, episodeId: episode.id });
    if (target.draft || target.origin === 'OWN' || target.orderVersion !== source.orderVersion
      || !target.playableEndMs) throw new StaleInventory();
    const pair = { source: identity(source), target: identity(target), offsetMs };
    const draft = await this.request<Draft>(asset, '/copy-plan', pair);
    if (draft.attempt !== target.attempt || draft.revision !== target.revision
      || draft.activationGeneration !== target.activationGeneration
      || !validTimes(timing(draft), target.playableEndMs)) {
      throw new StaleInventory();
    }
    return { ...pair, preview: timing(draft) };
  }

  async copy({ source, target, offsetMs, preview }: Plan) {
    return this.apply(target, '/copy', { source, target, offsetMs }, state =>
      state.revision === String(BigInt(target.revision) + 1n) && equalTimes(state.draft, preview));
  }

  async edit(current: MarkerState, action: Write, draft?: MarkerTimes) {
    if (action === 'save' && (!draft || !validTimes(draft, current.playableEndMs ?? 0))) throw new StaleInventory();
    if (action !== 'save' && !current.draft) throw new StaleInventory();
    const body = action === 'save' ? { ...binding(current), ...timing(draft!) } : binding(current);
    const increment = action === 'save' && equalTimes(current.draft, draft) ? 0n : 1n;
    return this.apply(current, action === 'save' ? '' : '/' + action, body, state => {
      if (state.revision !== String(BigInt(current.revision) + increment)) return false;
      if (action === 'confirm') {
        const delta = equalTimes(current.confirmed, current.draft) ? 0n : 1n;
        return !state.draft && state.origin === 'OWN' && equalTimes(state.confirmed, current.draft)
          && state.confirmedRevision === String(BigInt(current.confirmedRevision) + delta);
      }
      return state.confirmedRevision === current.confirmedRevision && equalTimes(state.confirmed, current.confirmed)
        && (action === 'discard' ? !state.draft : equalTimes(state.draft, draft));
    });
  }

  private async apply(cut: Identity, action: string, body: unknown, matches: (state: MarkerState) => boolean) {
    let result: MarkerState;
    try {
      result = checked(await this.request<MarkerState>(cut.videoAssetId, action, body), cut);
    } catch (error) {
      if (lostAccess(error) || (error instanceof ApiRequestError && error.status < 500)) throw error;
      // A lost response is never an instruction to send the same mutation again.
      result = await this.read(cut);
    }
    if (!matches(result)) throw new StaleInventory();
    return result;
  }
}
