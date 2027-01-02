import { describe, expect, it, vi } from 'vitest';
import type { AdminEpisode } from '../catalogAdminApi';
import { ApiRequestError, AuthenticationSupersededError, type ApiClient } from '../../../lib/api/client';
import { StaleInventory } from '../release/releaseApi';
import { MarkerApi, type MarkerState } from './markerApi';

const auth = { generation: 3, accessToken: 'test-only', userId: 'test' };
const id = (n: number) => '4533ede3-b0a5-4889-a03a-' + String(n).padStart(12, '0');
const state: MarkerState = { videoAssetId: id(1), titleId: id(2), episodeId: id(3), attempt: '7',
  activationGeneration: '21', revision: '9007199254740992', confirmedRevision: '0',
  orderVersion: '12', sourceStreams: [], active: false, playableEndMs: 6030 };
const draft = { chapters: [{ timeMs: 6029, label: 'Cuối' }] };
const next = { ...state, revision: '9007199254740993', draft: {
  ...draft, revision: '9007199254740993', attempt: '7', activationGeneration: '21' } };

function setup() {
  const request = vi.fn();
  const getAuthenticationSnapshot = vi.fn(() => auth);
  const client = { request, getAuthenticationSnapshot } as unknown as ApiClient;
  return { request, getAuthenticationSnapshot, api: new MarkerApi(client, auth, new AbortController().signal) };
}

describe('marker binding', () => {
  it('reconciles a lost response by exact revision and content without replaying PUT', async () => {
    const { request, api } = setup();
    request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(next);
    expect(await api.edit(state, 'save', draft)).toEqual(next);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][1]).toMatchObject({ method: 'PUT', singleAttempt: true,
      json: { ...draft, attempt: '7', activationGeneration: '21', revision: state.revision } });
    expect(request.mock.calls[1][1].method).toBeUndefined();
  });

  it('keeps the conflict if another editor wrote a different label', async () => {
    const { request, api } = setup();
    request.mockRejectedValueOnce(new Error()).mockResolvedValueOnce(next);
    await expect(api.edit(state, 'save', { chapters: [] })).rejects.toThrow(StaleInventory);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('retires delayed data from another session or cut', async () => {
    const { request, api, getAuthenticationSnapshot } = setup();
    request.mockResolvedValueOnce({ ...state, activationGeneration: '22' });
    await expect(api.read(state)).rejects.toThrow(StaleInventory);
    request.mockImplementationOnce(() => {
      getAuthenticationSnapshot.mockReturnValue({ ...auth, generation: 4 });
      return next;
    });
    await expect(api.read(state)).rejects.toThrow(AuthenticationSupersededError);
  });

  it('does not reread or retry after denial', async () => {
    const { request, api } = setup();
    request.mockRejectedValue(new ApiRequestError(403, null));
    await expect(api.edit(next, 'confirm')).rejects.toMatchObject({ status: 403 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reads all asset pages and reconciles a lost copy without resending the batch', async () => {
    const { request, api } = setup();
    const episode = { titleId: state.titleId, id: state.episodeId } as AdminEpisode;
    const assets = Array.from({ length: 101 }, (_, i) => ({
      id: id(i + 50), titleId: state.titleId, episodeId: state.episodeId,
      status: 'READY', active: false, candidate: true, retired: false
    }));
    for (const page of [0, 1]) {
      request.mockResolvedValueOnce({ items: assets.slice(page * 100, page * 100 + 100),
        page: { page, size: 100, totalElements: 101, totalPages: 2 } });
    }
    expect(await api.inventory(episode)).toEqual(assets);
    const source: MarkerState = { ...state, videoAssetId: id(6), confirmedRevision: '2', origin: 'OWN',
      confirmed: { chapters: [{ label: 'Cuối', timeMs: 6020 }], revision: '2' } };
    request.mockResolvedValueOnce({ ...state, draft: next.draft, revision: next.revision });
    await expect(api.plan(source, episode, state.videoAssetId, 0)).rejects.toThrow(StaleInventory);
    request.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...next.draft, revision: state.revision })
      .mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(next);
    const plan = await api.plan(source, episode, state.videoAssetId, 9);
    await expect(api.copy(plan)).resolves.toEqual(next);
    expect(request.mock.calls.filter(([path]) => path.endsWith('/copy'))).toHaveLength(1);
    expect(request.mock.calls.at(-1)?.[1].method).toBeUndefined();
  });

  it('requires an exact copy preview and never confirms the target automatically', async () => {
    const { request, api } = setup();
    const source = { ...next, videoAssetId: id(4), confirmed: { ...draft, revision: '2' } };
    const episode = { titleId: state.titleId, id: state.episodeId } as Parameters<MarkerApi['plan']>[1];
    request.mockResolvedValueOnce(state).mockResolvedValueOnce({ ...next.draft, revision: state.revision })
      .mockResolvedValueOnce(next);
    const plan = await api.plan(source, episode, state.videoAssetId, 0);
    expect(await api.copy(plan)).toEqual(next);
    expect(request.mock.calls.map(call => call[0].split('/').at(-1))).toEqual(['markers', 'copy-plan', 'copy']);
    expect(request.mock.calls[1][1].json).toEqual(request.mock.calls[2][1].json);
    expect(request.mock.calls[2][1].json.source).not.toHaveProperty('draft');
  });
});
