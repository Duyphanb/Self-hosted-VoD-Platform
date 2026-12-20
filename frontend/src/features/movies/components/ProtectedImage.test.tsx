import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient, ApiRequestError } from '../../../lib/api/client';
import type { Artwork } from '../artwork';
import { invalidateImages } from '../imageCache';
import { ProtectedImage } from './ProtectedImage';

const identity = { userId: 'viewer', generation: 1, accessToken: 'fixture' };
const client = new ApiClient('/api/v1', {
  getAuthenticationSnapshot: () => identity, refreshAccessToken: vi.fn(), onAuthenticationFailure: vi.fn()
});

vi.mock('../../auth/AuthContext', () => ({
  useApiClient: () => client,
  useAuth: () => ({ user: { id: identity.userId, roles: ['ROLE_USER'] }, generation: 1 })
}));

function art(kind: 'backdrop' | 'frame'): Artwork {
  return {
    grant: { ownerId: kind, ownerType: kind === 'frame' ? 'episode' : 'title', kind, version: 'one' },
    variants: [{ id: 'w320', width: 320, cap: 40960, path: '/' + kind, byteLength: 3 }]
  };
}

afterEach(() => {
  invalidateImages(client);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps an authorized backdrop throughout frame retries and withdraws it on pagehide', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private observeBox: (items: { isIntersecting: boolean }[]) => void) {}
    observe() { this.observeBox([{ isIntersecting: true }]); }
    disconnect() {}
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => 'blob:backdrop', revokeObjectURL: revoke
  }));
  const read = vi.spyOn(client, 'readBounded').mockImplementation(async path => {
    if (path === '/frame') throw new ApiRequestError(503, null);
    return new Uint8Array(3);
  });
  const { container, unmount } = render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><ProtectedImage art={art('frame')} fallback={art('backdrop')} /></MemoryRouter>
  </QueryClientProvider>);
  for (const delay of [5, 1200, 3200]) {
    await vi.advanceTimersByTimeAsync(delay);
    expect(container.querySelector('img')).toHaveAttribute('src', 'blob:backdrop');
    expect(revoke).not.toHaveBeenCalled();
  }
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/frame', '/backdrop', '/frame', '/frame']);
  window.dispatchEvent(new Event('pagehide'));
  expect(container.querySelector('img')).not.toHaveAttribute('src');
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:backdrop');
  unmount();
});
