import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, AuthenticationSupersededError, type ApiClient,
  type ApiRequestOptions } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import { ReleaseApi, type Catalog, type Row } from './releaseApi';

const identity = { generation: 2, userId: 'test', accessToken: 'test' };
const id = (i: number) => '30f5a74c-663d-4014-99cc-' + String(i).padStart(12, '0');
const episode = (n: number): AdminEpisode => ({
  id: id(n), titleId: id(0), version: '8', ordinal: n, currentReadyAssetId: id(n + 100), activationGeneration: '2',
  videoStatus: 'READY', candidateCount: 0, name: null, displayLabel: null, synopsis: null, status: 'DRAFT'
});
const episodes = Array.from({ length: 35 }, (_, i) => episode(i + 1));
const catalog: Catalog = {
  title: { id: id(0), contentType: 'TV_SEASON', status: 'PUBLISHED', version: '12' } as Catalog['title'],
  orderVersion: '11', episodes
};
function api(handle: (path: string, options: ApiRequestOptions) => unknown) {
  const request = vi.fn(handle);
  const auth = vi.fn(() => identity);
  const service = new ReleaseApi({ request, getAuthenticationSnapshot: auth } as unknown as ApiClient,
    identity, new AbortController().signal);
  return { request, auth, service };
}

function plan(ep: AdminEpisode) {
  return { titleId: id(0), type: 'TV_SEASON', titleStatus: 'PUBLISHED', titleVersion: '12', orderVersion: '11',
    scope: 'EPISODE', publicationSnapshot: 'a'.repeat(64), reasons: [],
    episodes: [{ episodeId: ep.id, ordinal: ep.ordinal, episodeStatus: ep.status, episodeVersion: ep.version,
      activeVideoAssetId: ep.currentReadyAssetId, activationGeneration: ep.activationGeneration, attempt: '1',
      setRevision: '4', reviewRevision: '7', reviewStatus: 'APPROVED', eligible: true, reasons: [] }] };
}

function page(ep: AdminEpisode, length: number, index: number, active = false) {
  const items = Array.from({ length }, (_, i) => ({
    id: id(200 + i), titleId: ep.titleId, episodeId: ep.id, status: 'READY', active: active && i === 0,
    candidate: !active || i !== 0, retired: false
  }));
  return { items: items.slice(index * 100, (index + 1) * 100),
    page: { page: index, size: 100, totalElements: length, totalPages: Math.ceil(length / 100) } };
}

const first = { ...episode(1), activationGeneration: '0', candidateCount: 1, currentReadyAssetId: null };
const firstCatalog = { ...catalog, episodes: [first] };
const action = { kind: 'activate', episode: first, firstOnly: true, timeline: 'NEW' } as const;
const activation = {
  confirmation: { titleId: id(0), episodeId: id(1), expectedTitleVersion: '12', expectedEpisodeVersion: '8',
    expectedOrderVersion: '11', expectedActivationGeneration: '0', timeline: 'NEW', active: null,
    target: { videoAssetId: id(200), attempt: '1', setRevision: '4', reviewRevision: '7', markerRevision: '0' },
    expectedEffect: 'KEEP', expectedMarkerEffect: 'KEEP', expectedVisibility: 'PRIVATE' },
  reasons: [], resumeKept: false, reviewStatus: 'APPROVED', before: [], after: [], hardCleanupRequired: false
};

describe('S5 release confirmations', () => {
  it('reads the entire inventory, requires a choice and freezes only the selected NEW target', async () => {
    const ep = { ...first, candidateCount: 101 };
    const selected = { ...action, episode: ep };
    const data = { ...catalog, episodes: [ep] };
    const { service, request } = api((path, options) => {
      if (options.method === 'POST') {
        return { episodeId: ep.id, activeVideoAssetId: id(200), activationGeneration: '1', timelineId: id(800) };
      }
      if (path.includes('/activation')) return activation;
      return page(ep, 101, path.includes('page=1') ? 1 : 0);
    });
    const ambiguous = await service.prepare(data, selected);
    expect(ambiguous.outcome).toBe('blocked');
    expect(ambiguous.candidates).toHaveLength(101);
    const row = await service.prepare(data, { ...selected, target: id(200) });
    expect(row.outcome).toBe('ready');
    expect(request.mock.calls.every(([, options]) => !options.method)).toBe(true);
    expect((await service.execute(data, [row], vi.fn()))[0].outcome).toBe('done');
    expect(request).toHaveBeenLastCalledWith('/admin/video-assets/' + id(200) + '/activation',
      expect.objectContaining({ singleAttempt: true, json: activation.confirmation, method: 'POST', identity }));
  });

  it.each(['active', 'generation', 'title', 'qa', 'duplicate'])('blocks a new or invalid %s before batch activation', async state => {
    const { service, request } = api(path => {
      if (path.includes('/activation')) {
        return { ...activation, reasons: state === 'qa' ? ['VIETSUB_REQUIRED'] : [],
          confirmation: { ...activation.confirmation,
            expectedActivationGeneration: state === 'generation' ? '2' : '0',
            expectedTitleVersion: state === 'title' ? '13' : '12' } };
      }
      const result = page(first, 1, 0, state === 'active');
      if (state === 'duplicate') result.items.push(result.items[0]);
      return result;
    });
    const row = await service.prepare(firstCatalog, action);
    expect(row.outcome).toBe('blocked');
    await service.execute(firstCatalog, [row], vi.fn());
    expect(request.mock.calls.every(([, options]) => !options.method)).toBe(true);
  });

  it('does not convert a first selection to a replacement when an active already exists', async () => {
    const ep = { ...episode(1), currentReadyAssetId: id(200) };
    const { service } = api(() => page(ep, 1, 0, true));
    const row = await service.prepare({ ...catalog, episodes: [ep] }, { ...action, episode: ep });
    expect(row.outcome).toBe('unchanged');
  });

  it('keeps a lost activation response uncertain after reading identical inventory and preview', async () => {
    let sent = false;
    const { service, request } = api((path, options) => {
      if (options.method === 'POST') {
        sent = true;
        throw new TypeError('offline');
      }
      if (path.endsWith('/preview')) return { episodeId: first.id, videoAssetId: id(200),
        activeVideoAssetId: id(200), activationGeneration: '1' };
      if (path.includes('/activation')) return activation;
      return page(first, 1, 0, sent);
    });
    const row = await service.prepare(firstCatalog, action);
    const [result] = await service.execute(firstCatalog, [row], vi.fn());
    expect(result.outcome).toBe('unknown');
    expect(result.observed).toContain(id(200));
    expect(request.mock.calls.map(([, options]) => options.method ?? 'GET')).toEqual(['GET', 'GET', 'POST', 'GET', 'GET']);
    await service.execute(firstCatalog, [result], vi.fn());
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('publishes 35 mixed rows sequentially, skips stale or blocked rows and continues past a known conflict', async () => {
    let pending = 0;
    let peak = 0;
    const sent: string[] = [];
    const { service } = api(async (path, options) => {
      if (options.method !== 'POST') {
        const ep = episodes.find(row => path.endsWith(row.id))!;
        const data = plan(ep);
        if (ep.ordinal === 3) data.episodes[0].eligible = false;
        if (ep.ordinal === 6) data.episodes[0].activationGeneration = '4';
        if (ep.ordinal === 7) data.orderVersion = '12';
        return data;
      }
      const body = options.json as { episode: { episodeId: string } };
      const key = body.episode.episodeId;
      sent.push(key);
      expect(options.singleAttempt).toBe(true);
      expect(body.episode).toEqual({ episodeId: key, ordinal: episodes.find(item => item.id === key)!.ordinal,
        episodeStatus: 'DRAFT', episodeVersion: '8', activeVideoAssetId: episodes.find(item => item.id === key)!.currentReadyAssetId,
        activationGeneration: '2', attempt: '1', setRevision: '4', reviewRevision: '7' });
      peak = Math.max(peak, ++pending);
      await Promise.resolve();
      pending--;
      if (key === id(2)) throw new ApiRequestError(409, null);
      return { id: key, scope: 'EPISODE', status: 'PUBLISHED', version: '9' };
    });
    const rows: Row[] = [];
    for (const item of episodes) rows.push(await service.prepare(catalog, { kind: 'publish', episode: item }));
    expect(sent).toEqual([]);
    const results = await service.execute(catalog, rows, vi.fn());
    expect(peak).toBe(1);
    expect(sent).toEqual(episodes.filter(ep => ![3, 6, 7].includes(ep.ordinal)).map(ep => ep.id));
    expect(results.filter(row => row.outcome === 'done')).toHaveLength(31);
    expect(results[1].outcome).toBe('failed');
    expect(results.filter(row => row.outcome === 'blocked')).toHaveLength(3);
  });

  it.each([401, 403, 500, 503, 0])('halts on %s and never replays publication after readback', async code => {
    let posts = 0;
    const { service, request } = api((path, options) => {
      if (options.method === 'POST') {
        posts++;
        if (!code) throw new TypeError('offline');
        throw new ApiRequestError(code, null);
      }
      const ep = episodes.find(row => path.endsWith(row.id))!;
      return plan(posts ? { ...ep, status: 'PUBLISHED' } : ep);
    });
    const rows = await Promise.all(episodes.slice(0, 2).map(ep =>
      service.prepare(catalog, { kind: 'publish', episode: ep })));
    const result = service.execute(catalog, rows, vi.fn());
    if ([401, 403].includes(code)) await expect(result).rejects.toMatchObject({ status: code });
    else {
      const [unknown, unsent] = await result;
      expect(unknown.outcome).toBe('unknown');
      expect(unknown.observed).toContain('đã công khai');
      expect(unsent.outcome).toBe('unsent');
      expect(request).toHaveBeenCalledTimes(4);
    }
    expect(posts).toBe(1);
  });

  it('stops between rows after a user change', async () => {
    const { service, auth, request } = api((path, options) => options.method === 'POST'
      ? { id: id(1), scope: 'EPISODE', status: 'PUBLISHED', version: '9' }
      : plan(episodes.find(ep => path.endsWith(ep.id))!));
    const rows = await Promise.all(episodes.slice(0, 2).map(ep =>
      service.prepare(catalog, { kind: 'publish', episode: ep })));
    await expect(service.execute(catalog, rows, current => {
      if (current[0].outcome === 'done') auth.mockReturnValue({ ...identity, generation: 3 });
    })).rejects.toBeInstanceOf(AuthenticationSupersededError);
    expect(request).toHaveBeenCalledTimes(3);
  });
});
