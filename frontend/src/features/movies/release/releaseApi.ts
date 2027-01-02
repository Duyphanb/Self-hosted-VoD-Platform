import { ApiRequestError, AuthenticationSupersededError, type ApiClient,
  type AuthenticationSnapshot } from '../../../lib/api/client';
import type { PageMeta } from '../../../lib/api/types';
import { isCanonicalUuid } from '../../../lib/uuid';
import type { AdminTitleDetail } from '../adminMoviesApi';
import type { AdminEpisode } from '../catalogAdminApi';

export interface Catalog {
  title: AdminTitleDetail;
  orderVersion: string;
  episodes: AdminEpisode[];
}

export interface Asset {
  id: string;
  episodeId: string;
  titleId: string;
  status: string;
  active: boolean;
  candidate: boolean;
  retired: boolean;
  superseded: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  createdAt: string;
  latestAttempt: number | null;
}

interface Binding {
  videoAssetId: string;
  attempt: string;
  setRevision: string;
  reviewRevision: string;
  markerRevision: string;
}

export interface Track {
  label: string;
  language: string;
  forced: boolean;
  primary: boolean;
  origin: 'OWN' | 'CARRIED';
  rightsRootId: string;
  available: boolean;
}

export type Timeline = 'SAME' | 'NEW';

interface Activation {
  confirmation: {
    titleId: string;
    episodeId: string;
    expectedTitleVersion: string;
    expectedEpisodeVersion: string;
    expectedOrderVersion: string;
    expectedActivationGeneration: string;
    timeline: Timeline;
    active: Binding | null;
    target: Binding;
    expectedEffect: 'KEEP' | 'COPY' | 'DROP';
    expectedMarkerEffect: 'KEEP' | 'COPY' | 'DROP';
    expectedVisibility: 'PRIVATE' | 'PUBLIC';
  };
  reasons: string[];
  resumeKept: boolean;
  targetMode: string | null;
  reviewStatus: string;
  before: Track[];
  after: Track[];
  hardCleanupRequired: boolean;
}

interface Entry {
  episodeId: string;
  ordinal: number;
  episodeStatus: string;
  episodeVersion: string;
  activeVideoAssetId: string | null;
  activationGeneration: string;
  attempt: string | null;
  setRevision: string | null;
  reviewRevision: string | null;
  reviewStatus: string | null;
  mode: string | null;
  eligible: boolean;
  reasons: string[];
}

interface Publication {
  titleId: string;
  type: string;
  titleStatus: string;
  titleVersion: string;
  orderVersion: string;
  scope: 'TITLE' | 'EPISODE';
  episodes: Entry[];
  reasons: string[];
  publicationSnapshot: string;
}

export type Action =
  | { kind: 'activate'; episode: AdminEpisode; target?: string; timeline: Timeline; firstOnly?: boolean }
  | { kind: 'publish'; episode?: AdminEpisode }
  | { kind: 'convert'; episode: AdminEpisode };

export type Outcome = 'ready' | 'blocked' | 'unchanged' | 'unsent' | 'sending' | 'done' | 'failed' | 'unknown';

export interface Row {
  action: Action;
  outcome: Outcome;
  message: string;
  activation?: Activation;
  publication?: Publication;
  candidates?: Asset[];
  observed?: string;
  requestId?: string | null;
}

const errors: Record<string, string> = {
  VIDEO_ASSET_NOT_ACTIVATABLE: 'Cần bản sẵn sàng, chưa được chọn và đúng trạng thái nháp.',
  ACTIVATION_CONFLICT: 'Kiểm tra lại bản phát, quyền, phụ đề và bản nháp mốc ở đích.',
  ACTIVATION_CARRY_INVALID: 'Có phụ đề hoặc mốc vượt thời lượng bản đích.',
  VIETSUB_REQUIRED: 'Cần duyệt Vietsub đúng bộ phụ đề và phiên bản sẽ phát.',
  PUBLICATION_CONFLICT: 'Kiểm tra lại trạng thái tựa, tập và phiên bản đã chọn.'
};
const stale = 'Dữ liệu đã thay đổi. Tải lại trước khi xác nhận.';
const reason = (codes: string[]) => codes.map(code => errors[code] ?? stale).join(' ');
const assetPath = (id: string) => '/admin/video-assets/' + id;
const titlePath = (id: string) => '/admin/titles/' + id;
const sameSet = (a?: string | null, b?: string | null) => (a ?? null) === (b ?? null);
const next = (version: string) => String(BigInt(version) + 1n);
const known = (e: unknown): e is ApiRequestError =>
  e instanceof ApiRequestError && [400, 404, 409, 422].includes(e.status);

export function lostAccess(e: unknown) {
  return e instanceof AuthenticationSupersededError
    || (e instanceof ApiRequestError && [401, 403].includes(e.status));
}

export class StaleInventory extends Error {}

function validAsset(row: Asset, episode: AdminEpisode) {
  return isCanonicalUuid(row.id) && row.episodeId === episode.id && row.titleId === episode.titleId
    && [row.active, row.candidate, row.retired].every(flag => typeof flag === 'boolean')
    && Number(row.active) + Number(row.candidate) + Number(row.retired) <= 1
    && (!row.active && !row.candidate || row.status === 'READY');
}

export function canConvert({ title, episodes }: Catalog) {
  return title.contentType !== 'MOVIE' && title.contentType !== 'UNKNOWN' && title.status === 'DRAFT'
    && episodes.length === 1 && episodes[0].ordinal === 1 && ['DRAFT', 'PUBLISHED'].includes(episodes[0].status);
}

export class ReleaseApi {
  constructor(private readonly client: ApiClient, private readonly identity: AuthenticationSnapshot,
    private readonly signal: AbortSignal) {}

  check() {
    this.signal.throwIfAborted();
    const auth = this.client.getAuthenticationSnapshot();
    if (auth?.userId !== this.identity.userId || auth.generation !== this.identity.generation) {
      throw new AuthenticationSupersededError();
    }
  }

  private async request<T>(path: string, json?: unknown, expectedStatus = 200) {
    this.check();
    const result = await this.client.request<T>(path, {
      authenticated: true, identity: this.identity, cache: 'no-store', expectedStatus,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(25_000)]),
      ...(json ? { method: 'POST', singleAttempt: true, json } : {})
    });
    this.check();
    return result;
  }

  async inventory(episode: AdminEpisode, compare = true) {
    const rows: Asset[] = [];
    let count: number | undefined;
    for (let page = 0; ; page++) {
      const query = new URLSearchParams({ titleId: episode.titleId, episodeId: episode.id, page: String(page), size: '100' });
      const { items, page: meta } = await this.request<{ items: Asset[]; page: PageMeta }>('/admin/video-assets?' + query);
      count ??= meta.totalElements;
      if (meta.page !== page || meta.size !== 100 || count !== meta.totalElements
        || meta.totalPages !== Math.ceil(count / 100) || items.length !== Math.min(100, count - rows.length)
        || items.some(row => !validAsset(row, episode))) throw new StaleInventory();
      rows.push(...items);
      if (rows.length === count) break;
    }
    const active = rows.filter(row => row.active);
    if (new Set(rows.map(row => row.id)).size !== count || active.length > 1
      || (compare && (!sameSet(active[0]?.id, episode.currentReadyAssetId)
        || rows.filter(row => row.candidate).length !== episode.candidateCount))) throw new StaleInventory();
    return rows;
  }

  private publication(id: string, episode?: AdminEpisode) {
    return this.request<Publication>(titlePath(id) + '/publication?scope='
      + (episode ? 'EPISODE&episodeId=' + episode.id : 'TITLE'));
  }

  async prepare(catalog: Catalog, action: Action): Promise<Row> {
    const { title, orderVersion, episodes } = catalog;
    const blocked = (message: string, extra: Partial<Row> = {}): Row => ({ action, outcome: 'blocked', message, ...extra });
    const ready = (extra: Partial<Row>): Row => ({ action, outcome: 'ready', message: '', ...extra });
    const ep = action.episode;
    if (ep && (ep.titleId !== title.id || !episodes.includes(ep))) return blocked(stale);
    try {
      if (action.kind === 'convert') {
        return canConvert(catalog) ? ready({}) : blocked(stale);
      }
      if (action.kind === 'activate') {
        const { episode, timeline } = action;
        const assets = await this.inventory(episode);
        if (action.firstOnly && episode.currentReadyAssetId) {
          return { action, outcome: 'unchanged', message: 'Đã có bản phát. Lô này chỉ chọn lần đầu.' };
        }
        const candidates = assets.filter(row => row.candidate);
        const target = action.target ?? (action.firstOnly && candidates.length === 1 ? candidates[0].id : null);
        if (!target) return blocked(candidates.length ? 'Chọn rõ một ứng viên rồi kiểm tra lại.' : 'Chưa có ứng viên.', { candidates });
        const asset = assets.find(value => value.id === target);
        if (!asset || asset.active || asset.retired || asset.status !== 'READY' || (action.firstOnly && !asset.candidate)) {
          return blocked(stale);
        }
        const activation = await this.request<Activation>(assetPath(target) + '/activation?timeline=' + timeline);
        const c = activation.confirmation;
        if (c.titleId !== title.id || c.episodeId !== episode.id || c.timeline !== timeline
          || c.expectedTitleVersion !== title.version || c.expectedEpisodeVersion !== episode.version
          || c.expectedOrderVersion !== orderVersion || c.expectedActivationGeneration !== episode.activationGeneration
          || !sameSet(c.active?.videoAssetId, episode.currentReadyAssetId) || c.target.videoAssetId !== target
          || (action.firstOnly && (c.active || timeline !== 'NEW' || c.expectedVisibility !== 'PRIVATE'))) return blocked(stale);
        if (activation.reasons.length) return blocked(reason(activation.reasons), { activation, candidates });
        return ready({ activation, candidates });
      }
      const publication = await this.publication(title.id, ep);
      if (publication.titleVersion !== title.version || publication.titleId !== title.id
        || publication.type !== title.contentType || publication.titleStatus !== title.status
        || publication.orderVersion !== orderVersion || publication.scope !== (ep ? 'EPISODE' : 'TITLE')) return blocked(stale);
      if ((ep?.status ?? title.status) === 'PUBLISHED') {
        return { action, outcome: 'unchanged', message: 'Đã công khai.' };
      }
      const visible = ep ? [ep] : episodes.filter(row => title.contentType === 'MOVIE' || row.status === 'PUBLISHED');
      if (publication.episodes.length !== visible.length || visible.some(row => !publication.episodes.some(item =>
        item.episodeId === row.id && item.episodeStatus === row.status && item.episodeVersion === row.version
        && item.activationGeneration === row.activationGeneration && item.ordinal === row.ordinal
        && sameSet(item.activeVideoAssetId, row.currentReadyAssetId)))) return blocked(stale);
      if (publication.reasons.length || publication.episodes.some(item => !item.eligible)) {
        return blocked(reason(publication.reasons) || stale, { publication });
      }
      return ready({ publication });
    } catch (error) {
      if (error instanceof StaleInventory) return blocked(stale);
      if (known(error)) return blocked(errors[error.apiError?.code ?? ''] ?? stale, { requestId: error.apiError?.requestId });
      throw error;
    }
  }

  private async commit(catalog: Catalog, row: Row) {
    const { title, orderVersion } = catalog;
    const { action, activation, publication } = row;
    if (action.kind === 'activate' && activation) {
      const c = activation.confirmation;
      const result = await this.request<{ episodeId: string; activeVideoAssetId: string; timelineId: string;
        activationGeneration: string }>(assetPath(c.target.videoAssetId) + '/activation', c);
      if (result.episodeId !== c.episodeId || result.activeVideoAssetId !== c.target.videoAssetId
        || !isCanonicalUuid(result.timelineId)
        || result.activationGeneration !== next(c.expectedActivationGeneration)) {
        throw new StaleInventory();
      }
      return;
    }
    if (action.kind === 'publish' && publication) {
      const { scope, titleVersion, publicationSnapshot, episodes } = publication;
      const item = episodes[0];
      const episode = (scope === 'EPISODE' || title.contentType === 'MOVIE') ? {
        episodeId: item.episodeId, ordinal: item.ordinal, episodeStatus: item.episodeStatus,
        episodeVersion: item.episodeVersion, activeVideoAssetId: item.activeVideoAssetId,
        activationGeneration: item.activationGeneration, attempt: item.attempt, setRevision: item.setRevision,
        reviewRevision: item.reviewRevision
      } : undefined;
      const result = await this.request<{ scope: string; id: string; status: string; version: string }>(
        titlePath(title.id) + '/publish', { scope, expectedStatus: 'DRAFT', expectedTitleVersion: titleVersion,
          expectedOrderVersion: publication.orderVersion, publicationSnapshot, ...(episode && { episode }) });
      if (result.id !== (action.episode?.id ?? title.id) || result.scope !== scope || result.status !== 'PUBLISHED'
        || result.version !== next(action.episode?.version ?? titleVersion)) throw new StaleInventory();
      return;
    }
    if (action.kind === 'convert') {
      const { episode } = action;
      await this.request(titlePath(title.id) + '/convert-to-movie', {
        confirmed: true, expectedTitleVersion: title.version, expectedOrderVersion: orderVersion,
        episodeId: episode.id, expectedEpisodeVersion: episode.version, expectedEpisodeStatus: episode.status
      }, 204);
      return;
    }
    throw new StaleInventory();
  }

  // Observation is independent of attribution. A matching GET never proves who committed a lost POST.
  async observe(catalog: Catalog, row: Row): Promise<string> {
    const { action, activation } = row;
    if (action.kind === 'activate' && activation) {
      const id = activation.confirmation.target.videoAssetId;
      const inventory = await this.inventory(action.episode, false);
      const current = await this.request<{ videoAssetId: string; episodeId: string; activeVideoAssetId: string | null;
        activationGeneration: string }>(assetPath(id) + '/preview');
      if (current.episodeId !== action.episode.id || current.videoAssetId !== id
        || !sameSet(inventory.find(item => item.active)?.id, current.activeVideoAssetId)) throw new StaleInventory();
      return current.activeVideoAssetId ? 'Hiện chọn ' + current.activeVideoAssetId + ' · lần ' + current.activationGeneration
        : 'Hiện chưa chọn bản phát.';
    }
    if (action.kind === 'publish') {
      const current = await this.publication(catalog.title.id, action.episode);
      const status = action.episode ? current.episodes.find(ep => ep.episodeId === action.episode?.id)?.episodeStatus
        : current.titleStatus;
      if (!status || current.titleId !== catalog.title.id) throw new StaleInventory();
      return status === 'PUBLISHED' ? 'Hiện đã công khai.' : status === 'DRAFT' ? 'Hiện vẫn là nháp.' : 'Đã lưu trữ.';
    }
    const current = await this.request<AdminTitleDetail>(titlePath(catalog.title.id));
    if (current.id !== catalog.title.id) throw new StaleInventory();
    return current.contentType === 'MOVIE' && current.status === 'DRAFT' ? 'Hiện là phim lẻ nháp.'
      : 'Kiểm tra lại thông tin và loại tựa.';
  }

  async execute(catalog: Catalog, review: Row[], notify: (rows: Row[]) => void) {
    const rows = review.map(row => row.outcome === 'ready' ? { ...row, outcome: 'unsent' as const } : row);
    const show = (i: number, patch: Partial<Row>) => {
      rows[i] = { ...rows[i], ...patch };
      notify([...rows]);
    };
    for (const [i, row] of rows.entries()) {
      if (row.outcome !== 'unsent' || review[i].outcome !== 'ready') continue;
      this.check();
      show(i, { outcome: 'sending' });
      try {
        await this.commit(catalog, row);
        show(i, { outcome: 'done' });
      } catch (error) {
        this.check();
        if (lostAccess(error)) throw error;
        const requestId = error instanceof ApiRequestError ? error.apiError?.requestId : undefined;
        if (known(error)) {
          show(i, { outcome: 'failed', message: errors[error.apiError?.code ?? ''] ?? stale, requestId });
          continue;
        }
        show(i, { outcome: 'unknown', message: 'Đã dừng gửi. Chỉ đọc lại để đối chiếu, không tự gửi lại.', requestId });
        try {
          show(i, { observed: await this.observe(catalog, row) });
        } catch (readError) {
          this.check();
          if (lostAccess(readError)) throw readError;
          show(i, { observed: 'Chưa đọc được trạng thái hiện tại.' });
        }
        break;
      }
    }
    return rows;
  }
}
