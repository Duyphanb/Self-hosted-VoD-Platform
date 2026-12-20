import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient, AuthenticationSupersededError } from './client';

const identity = { userId: 'viewer', generation: 1, accessToken: 'fixture' };
const options = () => ({
  identity, signal: new AbortController().signal, timeoutMs: 100, mediaType: 'image/webp', limit: 3
});
const headers = { 'Content-Type': 'image/webp' };
const fetchMock = vi.fn<typeof fetch>();
const auth = {
  getAuthenticationSnapshot: vi.fn(() => identity),
  refreshAccessToken: vi.fn(async () => 'renewed'),
  onAuthenticationFailure: vi.fn()
};

describe('bounded authenticated reads', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    auth.getAuthenticationSnapshot.mockReturnValue(identity);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('counts chunked cap+1, aborts the reader and rejects bad metadata', async () => {
    const client = new ApiClient('/api/v1', auth);
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(3));
        controller.enqueue(new Uint8Array(1));
      }, cancel
    });
    fetchMock.mockResolvedValueOnce(new Response(stream, { headers }));
    await expect(client.readBounded('/fixture', options())).rejects.toThrow('exceeds');
    expect(cancel).toHaveBeenCalledOnce();
    for (const response of [
      new Response('ab', { headers: { ...headers, 'Content-Length': '3' } }),
      new Response('a', { headers: { ...headers, 'Content-Length': '4' } }),
      new Response('ab', { headers: { 'Content-Type': 'text/html' } }),
      new Response(null, { status: 302, headers: { Location: '/fixture' } })
    ]) {
      fetchMock.mockResolvedValueOnce(response);
      await expect(client.readBounded('/fixture', options())).rejects.toThrow();
    }
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store', redirect: 'error' });
  });

  it('cancels stalled bodies and keeps a 503 session', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const client = new ApiClient('/api/v1', auth);
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { headers }));
    const check = expect(client.readBounded('/fixture', options())).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(101);
    await check;
    expect(cancel).toHaveBeenCalledOnce();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(client.readBounded('/fixture', options())).rejects.toMatchObject({ status: 503 });
    expect(auth.onAuthenticationFailure).not.toHaveBeenCalled();
  });

  it('shares one refresh and never replays after a generation change', async () => {
    const client = new ApiClient('/api/v1', auth);
    fetchMock.mockImplementation(async () => new Response(null, { status: 401 }));
    auth.refreshAccessToken.mockImplementation(async () => {
      auth.getAuthenticationSnapshot.mockReturnValue({ ...identity, generation: 2 });
      return 'other';
    });
    const results = await Promise.allSettled([
      client.readBounded('/a', options()), client.readBounded('/b', options())
    ]);
    expect(auth.refreshAccessToken).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(AuthenticationSupersededError);
    }
  });
});
