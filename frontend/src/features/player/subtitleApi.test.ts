import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiRequestError } from '../../lib/api/client';
import { decodeVietsub, readSubtitle, subtitleLoadBudget } from './subtitleApi';
import { isHlsProxyUrl } from './hlsAuthentication';
import { fetchPlaybackInfo } from './playbackApi';

const asset = '5f1e2d3c-4b5a-4968-8776-655443322110';
const id = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const path = `/video-assets/${asset}/subtitles/9/${id}`;
const track = { path, id, language: 'vi', label: 'vi', default: false, forced: false, byteLength: 10 };
const binding = { vietsubRevision: '9', vietsubMode: 'SIDECAR', subtitles: [track] };
const identity = { generation: 1, userId: 'one', accessToken: 'fixture' };
const fetcher = vi.fn<typeof fetch>();
const auth = {
  getAuthenticationSnapshot: () => identity,
  refreshAccessToken: vi.fn(async () => 'new'),
  onAuthenticationFailure: vi.fn()
};

describe('Vietsub transport', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetcher);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetAllMocks();
  });
  it('pins each HLS namespace and rejects foreign assets and query strings', () => {
    const scope = { asset, preview: true };
    const prefix = '/hls/admin/video-assets/' + asset;
    expect(isHlsProxyUrl(prefix + '/master.m3u8', scope)).toBe(true);
    expect(isHlsProxyUrl(prefix + '/segments/seg_123.ts', scope)).toBe(true);
    for (const invalid of ['/other', '/master.m3u8?x=1', '/segments/file.mp4', '/segments/x/y.ts']) {
      expect(isHlsProxyUrl(prefix + invalid, scope)).toBe(false);
    }
    expect(isHlsProxyUrl(prefix + '/master.m3u8', { asset: id, preview: true })).toBe(false);
    expect(isHlsProxyUrl(prefix + '/master.m3u8', { asset, preview: false })).toBe(false);
    expect(isHlsProxyUrl('/hls/video-assets/' + asset + '/master.m3u8', scope)).toBe(false);
  });
  it('checks the exact revision and role regardless of default', () => {
    expect(decodeVietsub(binding, asset)?.tracks[0].id).toBe(id);
    for (const invalid of [{ id: asset }, { path: path + '?x' }, { byteLength: 2097153 }, { forced: true }]) {
      expect(decodeVietsub({ ...binding, subtitles: [{ ...track, ...invalid }] }, asset)).toBeNull();
    }
    expect(decodeVietsub({ ...binding, vietsubRevision: '10' }, asset)).toBeNull();
  });
  it.each([[401, 503], [503, 401], [503, 503]])('shares the two GETs across %i and %i', async (one, two) => {
    const client = new ApiClient('/api/v1', auth);
    fetcher.mockResolvedValueOnce(new Response(null, { status: one }))
      .mockResolvedValueOnce(new Response(null, { status: two }));
    const budget = subtitleLoadBudget();
    const result = readSubtitle(client, track, identity, new AbortController().signal, budget);
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1' + path);
    expect(auth.onAuthenticationFailure).not.toHaveBeenCalled();
    expect(budget.remaining).toBe(0);
  });
  it.each([new ApiRequestError(503, null), new TypeError('network')])(
    'does not retry a subtitle GET after shared recovery fails with %s', async failure => {
      const client = new ApiClient('/api/v1', auth);
      fetcher.mockImplementation(async () => new Response(null, { status: 401 }));
      auth.refreshAccessToken.mockRejectedValueOnce(failure);
      const result = readSubtitle(client, track, identity, new AbortController().signal, subtitleLoadBudget());
      const rejected = expect(result).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(1000);
      await rejected;
      expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(auth.onAuthenticationFailure).not.toHaveBeenCalled();
    }
  );
  it('shares recovery across replacement reads but allows a new manual load', async () => {
    const client = new ApiClient('/api/v1', auth);
    const budget = subtitleLoadBudget();
    const signal = new AbortController().signal;
    fetcher.mockImplementation(async () => new Response(null, { status: 401 }));
    auth.refreshAccessToken.mockRejectedValueOnce(new TypeError('network'));
    await expect(readSubtitle(client, track, identity, signal, budget)).rejects.toThrow();
    const replacement = { ...track, path: path.replace('/9/', '/10/') };
    await expect(readSubtitle(client, replacement, identity, signal, budget)).rejects.toMatchObject({ status: 401 });
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(auth.onAuthenticationFailure).not.toHaveBeenCalled();
    await expect(readSubtitle(client, replacement, identity, signal, subtitleLoadBudget()))
      .rejects.toMatchObject({ status: 401 });
    expect(auth.refreshAccessToken).toHaveBeenCalledTimes(2);
    expect(auth.onAuthenticationFailure).toHaveBeenCalledOnce();
  });
  it('ends the session when shared recovery rejects the current credentials', async () => {
    const client = new ApiClient('/api/v1', auth);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    auth.refreshAccessToken.mockRejectedValueOnce(new ApiRequestError(401, null));
    await expect(readSubtitle(client, track, identity, new AbortController().signal, subtitleLoadBudget()))
      .rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    expect(auth.onAuthenticationFailure).toHaveBeenCalledOnce();
  });
  it('expires the playback recheck while another caller continues the same refresh', async () => {
    const client = new ApiClient('/api/v1', auth);
    const abort = new AbortController();
    const timeout = new DOMException('Deadline reached', 'TimeoutError');
    let finish!: (token: string) => void;
    auth.refreshAccessToken.mockImplementationOnce(() => new Promise(resolve => {
      finish = resolve;
    }));
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const rejected = vi.fn();
    const pending = fetchPlaybackInfo(client, id, abort.signal, identity).catch(rejected);
    await vi.advanceTimersByTimeAsync(0);
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    const other = client.recoverAuthentication(identity);
    abort.abort(timeout);
    await vi.advanceTimersByTimeAsync(0);
    expect(rejected).toHaveBeenCalledWith(timeout);

    finish('new');
    await expect(other).resolves.toMatchObject({ userId: identity.userId });
    await pending;
    expect(fetcher).toHaveBeenCalledOnce();
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    expect(auth.onAuthenticationFailure).not.toHaveBeenCalled();
  });
  it('cancels the delay on logout and never retries invalid bytes', async () => {
    const client = new ApiClient('/api/v1', auth);
    const abort = new AbortController();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const failed = expect(readSubtitle(client, track, identity, abort.signal, subtitleLoadBudget())).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(499);
    abort.abort();
    await failed;
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledOnce();
    const headers = { 'Content-Type': 'text/vtt', 'Content-Length': '10' };
    fetcher.mockResolvedValueOnce(new Response('0123456789', { headers }));
    await expect(readSubtitle(client, track, identity, new AbortController().signal, subtitleLoadBudget()))
      .rejects.toThrow('Invalid canonical');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
