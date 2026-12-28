import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiClient, ApiRequestError } from '../../lib/api/client';
import { choose, decodeArt, type Grant } from './artwork';
import { elapsed, ImageCache, images, invalidateImages } from './imageCache';

const id = '6f1c0f55-2d4a-4b64-9a43-1d0f3c7b8e21';
const grant: Grant = { ownerId: id, ownerType: 'title', kind: 'poster', version: id };
const size = { id: 'p192', width: 192, path: '/fixture', byteLength: 3, cap: 36 * 1024 };
const session = { userId: id, generation: 1, accessToken: 'fixture' };
const client = new ApiClient('/api/v1', {
  getAuthenticationSnapshot: () => session, refreshAccessToken: vi.fn(), onAuthenticationFailure: vi.fn()
});
const create = vi.fn(() => 'blob:fixture');
const revoke = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
});

afterEach(() => {
  invalidateImages(client);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('rejects cross-owner paths, cap overflow and wrong shapes and chooses stable DPR', () => {
  const path = `/titles/${id}/images/poster/${id}/p192`;
  const variant = { id: 'p192', width: 192, height: 288, path, byteLength: 100 };
  for (const bad of [{ path: 'https://example.test' }, { byteLength: 36865 }, { height: 1 }, { path: path + '?' }]) {
    expect(decodeArt({ version: id, variants: [{ ...variant, ...bad }] }, id, 'poster')).toBeNull();
  }
  const art = decodeArt({ version: id, variants: [variant,
    { ...variant, id: 'p384', width: 384, height: 576, path: path.replace('p192', 'p384') }] }, id, 'poster')!;
  expect(choose(art, 96, 144, 4).id).toBe('p192');
  expect(choose(art, 97, 145, 2).id).toBe('p384');
});

it('finishes visible transfers before the one speculative backdrop and cancels it on pause', async () => {
  const cache = images(client)!;
  const next = { ...grant, ownerId: 'next', kind: 'backdrop' as const };
  let finish!: (data: Uint8Array) => void;
  const first = new Promise<Uint8Array>(resolve => {
    finish = resolve;
  });
  const read = vi.spyOn(client, 'readBounded').mockImplementation(path =>
    path === '/visible' ? first : new Promise<Uint8Array>(() => undefined));
  const cancel = cache.subscribe(next, { ...size, path: '/next' }, vi.fn(), undefined, () => true);
  cache.subscribe(grant, { ...size, path: '/visible' }, vi.fn());
  await vi.advanceTimersByTimeAsync(250);
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/visible']);
  finish(new Uint8Array(3));
  await vi.advanceTimersByTimeAsync(10);
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/visible', '/next']);
  const signal = read.mock.calls[1][1].signal;
  cancel();
  expect(signal.aborted).toBe(true);
});

it.each(['/home', '/collections', '/collections/' + id])('shares one 1024 KiB first round on %s', async path => {
  history.replaceState(null, '', path);
  try {
    const cache = images(client)!;
    const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(1));
    for (let i = 0; i < 9; i++) {
      const large = { ...size, path: '/p576-' + i, byteLength: 144 * 1024, cap: 144 * 1024 };
      cache.subscribe({ ...grant, ownerId: id + i }, large, vi.fn());
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(read).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(200);
    expect(read).toHaveBeenCalledTimes(9);
  } finally {
    history.replaceState(null, '', '/');
  }
});

it('keeps viewer and admin paths, bytes and renewal proofs separate for the same tuple', async () => {
  const path = `/titles/${id}/images/poster/${id}/p192`;
  const variant = { id: 'p192', width: 192, height: 288, path: '/admin' + path, byteLength: 3 };
  const raw = { version: id, variants: [variant] };
  expect(decodeArt(raw, id, 'poster')).toBeNull();
  const admin = decodeArt(raw, id, 'poster', 'admin')!;
  const read = vi.spyOn(client, 'readBounded').mockImplementation(async url =>
    url.endsWith('/grants') ? new TextEncoder().encode('[true]') : new Uint8Array(3));
  const cache = images(client)!;
  cache.subscribe(grant, { ...size, path }, vi.fn());
  cache.subscribe(admin.grant, admin.variants[0], vi.fn());
  await vi.advanceTimersByTimeAsync(21000);
  expect(read).toHaveBeenCalledWith('/images/grants', expect.objectContaining({ grants: [grant] }));
  expect(read).toHaveBeenCalledWith('/admin/images/grants', expect.objectContaining({ grants: [grant] }));
  expect(create).toHaveBeenCalledTimes(2);
});

it.each(['/images/grants', '/admin/images/grants'])('isolates a denial from %s', async denied => {
  const path = `/titles/${id}/images/poster/${id}/p192`;
  vi.spyOn(client, 'readBounded').mockImplementation(async url =>
    url.endsWith('/grants') ? new TextEncoder().encode(JSON.stringify([url !== denied])) : new Uint8Array(3));
  const cache = images(client)!;
  const viewer = vi.fn();
  const admin = vi.fn();
  cache.subscribe(grant, { ...size, path }, viewer);
  cache.subscribe(grant, { ...size, path: '/admin' + path }, admin);
  await vi.advanceTimersByTimeAsync(21000);
  const [blocked, allowed] = denied.startsWith('/admin/') ? [admin, viewer] : [viewer, admin];
  expect(blocked).toHaveBeenLastCalledWith(null, 'denied');
  expect(allowed).toHaveBeenLastCalledWith('blob:fixture');
});

it('pins a single transfer until last release and refuses denied reuse', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValueOnce(new Uint8Array(3))
    .mockResolvedValue(new TextEncoder().encode('[false]'));
  const cache = images(client)!;
  const show = vi.fn();
  const a = cache.subscribe(grant, size, show);
  const b = cache.subscribe(grant, size, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  expect(show).toHaveBeenCalledWith('blob:fixture');
  a();
  expect(revoke).not.toHaveBeenCalled();
  b();
  expect(revoke).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(31000);
  cache.subscribe(grant, size, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenLastCalledWith('/images/grants', expect.objectContaining({ grants: [grant] }));
  expect(create).toHaveBeenCalledOnce();
});

it('charges pending reservations at the ceiling and defers excess pins', async () => {
  const read = vi.spyOn(client, 'readBounded').mockImplementation(() => new Promise(() => {}));
  const cache = images(client)!;
  const release = Array.from({ length: 100 }, (_, index) =>
    cache.subscribe(grant, { ...size, path: '/' + index, cap: 450 * 1024 }, vi.fn()));
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(4);
  expect(cache['entries'].size).toBe(18);
  release.forEach(stop => stop());
  expect(cache['entries'].size).toBe(0);
  expect(read.mock.calls.every(call => call[1].signal.aborted)).toBe(true);
});

it('measures from dispatch, renews near 20 seconds and detaches immediately on denial', async () => {
  const read = vi.spyOn(client, 'readBounded').mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 1000));
    return new Uint8Array(3);
  }).mockResolvedValue(new TextEncoder().encode('[false]'));
  const show = vi.fn();
  images(client)!.subscribe(grant, size, show);
  await vi.advanceTimersByTimeAsync(19999);
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(201);
  expect(read).toHaveBeenCalledTimes(2);
  expect(show).toHaveBeenLastCalledWith(null, 'denied');
  expect(revoke).toHaveBeenCalledOnce();
  expect(elapsed({ wall: Date.now() + 1, mono: 0 })).toBe(Infinity);
});

it('measures grant-only revisits at 31s across B0 to B3 and 2/4/6 transfer limits', async () => {
  for (const transfers of [2, 4, 6]) {
    for (const [index, retention] of [0, 30000, 300000, 300000].entries()) {
      const cache = new ImageCache(client, session, {
        transfers, retention, entries: index === 3 ? 128 : 64, bytes: (index === 3 ? 16 : 8) * 1024 * 1024
      });
      let total = 0;
      let peak = 0;
      let active = 0;
      let grants = 0;
      const read = vi.spyOn(client, 'readBounded').mockImplementation(async (_, options) => {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        if (options.grants) {
          grants++;
          return new TextEncoder().encode(JSON.stringify(options.grants.map(() => true)));
        }
        total += options.length!;
        return new Uint8Array(options.length!);
      });
      const visit = () => Array.from({ length: 24 }, (_, i) => cache.subscribe(
        { ...grant, ownerId: id.slice(0, -2) + String(i).padStart(2, '0') },
        { ...size, path: '/poster/' + i, byteLength: 32768 }, vi.fn()));
      const first = visit();
      await vi.advanceTimersByTimeAsync(1000);
      first.forEach(stop => stop());
      await vi.advanceTimersByTimeAsync(31000);
      const second = visit();
      await vi.advanceTimersByTimeAsync(1000);
      expect(peak).toBe(transfers);
      expect(total).toBe(24 * 32768 * (index < 2 ? 2 : 1));
      expect(grants).toBe(index < 2 ? 0 : 1);
      second.forEach(stop => stop());
      cache.dispose();
      read.mockRestore();
    }
  }
});

// Simulate one still-visible box. The component owns its rescan callback until it leaves the viewport.
function visible(cache: ImageCache, path: string, show = vi.fn()) {
  let release: () => void;
  const scan = () => {
    release = cache.subscribe(grant, { ...size, path }, show, scan);
  };
  scan();
  return () => release();
}

it('holds at most 64 fetch keys and releases expired pins without extending the byte TTL', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = images(client)!;
  const pins = Array.from({ length: 65 }, (_, i) =>
    visible(cache, '/p/' + i));
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(64);
  expect(cache['demand'].size).toBe(64);
  expect(cache['entries'].size).toBe(64);
  pins[0]();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(65);
  expect(cache['demand'].size).toBe(64);
  expect(cache['entries'].size).toBe(64);
  pins.slice(1).forEach(stop => stop());
  await vi.advanceTimersByTimeAsync(300200);
  expect(cache['entries'].size).toBe(0);
  expect(revoke).toHaveBeenCalledTimes(65);
});

it('revokes the expired URL before a suspended renewal attaches and preserves other batch pins', async () => {
  let complete!: (bytes: Uint8Array) => void;
  const renewal = new Promise<Uint8Array>(resolve => {
    complete = resolve;
  });
  vi.spyOn(client, 'readBounded').mockResolvedValueOnce(new Uint8Array(3))
    .mockResolvedValueOnce(new Uint8Array(3)).mockReturnValueOnce(renewal);
  const cache = images(client)!;
  const show = vi.fn();
  const release = cache.subscribe(grant, size, vi.fn());
  cache.subscribe({ ...grant, ownerId: 'second' }, { ...size, path: '/second' }, show);
  await vi.advanceTimersByTimeAsync(20000);
  release();
  vi.setSystemTime(Date.now() + 11000);
  create.mockReturnValueOnce('blob:renewed');
  complete(new TextEncoder().encode('[true,true]'));
  await vi.advanceTimersByTimeAsync(0);
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(show.mock.calls.slice(-2)).toEqual([[null], ['blob:renewed']]);
});

it('releases failed GET reservations after exactly two delayed retries', async () => {
  const read = vi.spyOn(client, 'readBounded').mockRejectedValue(new Error('outage'));
  const cache = images(client)!;
  cache.subscribe(grant, size, vi.fn());
  await vi.advanceTimersByTimeAsync(999);
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(cache['entries'].size).toBe(0);
});

it('does not repin stale idle bytes after sleep before the cleanup timer runs', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = images(client)!;
  const stop = cache.subscribe(grant, size, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  stop();
  vi.setSystemTime(Date.now() + 300001);
  cache.subscribe(grant, size, vi.fn());
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith(size.path, expect.objectContaining({ length: 3 }));
});

it('admits all deferred subscribers for the same key when one slot opens', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = new ImageCache(client, session, { transfers: 1, retention: 300000, entries: 1, bytes: 65536 });
  const first = cache.subscribe(grant, size, vi.fn());
  const consumers = [vi.fn(), vi.fn()];
  consumers.forEach(show => visible(cache, '/next', show));
  await vi.advanceTimersByTimeAsync(1);
  first();
  await vi.advanceTimersByTimeAsync(1);
  for (const show of consumers) expect(show).toHaveBeenCalledWith('blob:fixture');
  expect(read).toHaveBeenCalledTimes(2);
  cache.dispose();
});

it('withdraws every old version pin and discards its late grant after a switch', async () => {
  let finish!: (response: Uint8Array) => void;
  const renewal = new Promise<Uint8Array>(resolve => {
    finish = resolve;
  });
  vi.spyOn(client, 'readBounded').mockImplementation(async path =>
    path === '/images/grants' ? renewal : new Uint8Array(3));
  const cache = images(client)!;
  const old = vi.fn();
  const next = vi.fn();
  const release = cache.subscribe(grant, size, vi.fn());
  cache.subscribe(grant, size, old);
  await vi.advanceTimersByTimeAsync(1);
  release();
  cache.subscribe({ ...grant, version: 'new' }, { ...size, path: '/new' }, next);
  expect(old).toHaveBeenLastCalledWith(null);
  expect(revoke).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  finish(new TextEncoder().encode('[true]'));
  await vi.advanceTimersByTimeAsync(1);
  expect(old).toHaveBeenLastCalledWith(null, 'denied');
  expect(next).toHaveBeenCalledWith('blob:fixture');
  expect(create).toHaveBeenCalledTimes(2);
});

it('discards the older pending GET even if it completes after the new version', async () => {
  let finish!: (response: Uint8Array) => void;
  const late = new Promise<Uint8Array>(resolve => {
    finish = resolve;
  });
  const read = vi.spyOn(client, 'readBounded').mockImplementation(async path =>
    path === '/new' ? new Uint8Array(3) : late);
  const cache = images(client)!;
  const old = vi.fn();
  const next = vi.fn();
  cache.subscribe(grant, size, old);
  await vi.advanceTimersByTimeAsync(1);
  cache.subscribe({ ...grant, version: 'new' }, { ...size, path: '/new' }, next);
  await vi.advanceTimersByTimeAsync(1);
  expect(read.mock.calls[0][1].signal.aborted).toBe(true);
  expect(next).toHaveBeenCalledWith('blob:fixture');
  finish(new Uint8Array(3));
  await vi.advanceTimersByTimeAsync(201);
  expect(read).toHaveBeenCalledTimes(2);
  expect(old).not.toHaveBeenCalledWith('blob:fixture');
  expect(next).toHaveBeenLastCalledWith('blob:fixture');
  expect(create).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled();
});

it('notifies pinned siblings and later consumers of the reason for fallback', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = images(client)!;
  const other = vi.fn();
  const late = vi.fn();
  const sibling = { ...size, path: '/second-size' };
  cache.subscribe(grant, size, vi.fn());
  cache.subscribe(grant, sibling, other);
  await vi.advanceTimersByTimeAsync(1);
  read.mockResolvedValue(new TextEncoder().encode('[false]'));
  await vi.advanceTimersByTimeAsync(20100);
  expect(other).toHaveBeenLastCalledWith(null, 'denied');
  cache.subscribe(grant, sibling, late);
  await vi.advanceTimersByTimeAsync(1);
  expect(late).toHaveBeenCalledWith(null, 'denied');
  expect(read).toHaveBeenCalledTimes(3);
});

it('drops offscreen overflow consumers before a capacity rescan', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = new ImageCache(client, session, { transfers: 1, retention: 300000, entries: 1, bytes: 65536 });
  const first = cache.subscribe(grant, size, vi.fn());
  const gone = visible(cache, '/gone');
  visible(cache, '/visible');
  await vi.advanceTimersByTimeAsync(1);
  gone();
  first();
  await vi.advanceTimersByTimeAsync(1);
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/fixture', '/visible']);
  expect(cache['demand'].size).toBe(1);
  cache.dispose();
});

it('returns the failed frame slot to its backdrop while all 64 boxes remain visible', async () => {
  const read = vi.spyOn(client, 'readBounded').mockImplementation(async path => {
    if (path === '/frame') throw new ApiRequestError(404, null);
    return new Uint8Array(3);
  });
  const cache = images(client)!;
  const fallback = vi.fn();
  const pins = Array.from({ length: 63 }, (_, i) => visible(cache, '/p/' + i));
  const frame: Grant = { ...grant, kind: 'frame', ownerType: 'episode' };
  const backdrop: Grant = { ...grant, kind: 'backdrop' };
  const release = cache.subscribe(frame, { ...size, path: '/frame' }, (_, failure) => {
    if (failure) pins.push(cache.subscribe(backdrop, { ...size, path: '/backdrop' }, fallback));
  });
  await vi.advanceTimersByTimeAsync(201);
  expect(fallback).toHaveBeenCalledWith('blob:fixture');
  expect(read).toHaveBeenCalledTimes(65);
  expect(cache['demand'].size).toBe(64);
  expect(cache['entries'].size).toBe(64);
  release();
  pins.forEach(stop => stop());
  expect(cache['blocked'].size).toBe(0);
});

it('revokes a pinned old version before admitting the new one at full capacity', async () => {
  const read = vi.spyOn(client, 'readBounded').mockResolvedValue(new Uint8Array(3));
  const cache = new ImageCache(client, session, { transfers: 1, retention: 300000, entries: 1, bytes: 65536 });
  const old = vi.fn();
  const next = vi.fn();
  cache.subscribe(grant, size, old);
  await vi.advanceTimersByTimeAsync(1);
  cache.subscribe({ ...grant, version: 'new' }, { ...size, path: '/new' }, next);
  expect(revoke).toHaveBeenCalledOnce();
  expect(old).toHaveBeenLastCalledWith(null, 'denied');
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(201);
  expect(next).toHaveBeenCalledWith('blob:fixture');
  expect(read.mock.calls.map(([path]) => path)).toEqual(['/fixture', '/new']);
  expect(cache['demand'].size).toBe(1);
  cache.dispose();
});

it('rescans visible unavailable keys on focus after exhausting a retry cycle', async () => {
  const read = vi.spyOn(client, 'readBounded').mockRejectedValue(new Error('temporary outage'));
  const cache = images(client)!;
  const show = vi.fn();
  const stop = visible(cache, '/recover', show);
  await vi.advanceTimersByTimeAsync(9000);
  expect(read).toHaveBeenCalledTimes(3);
  read.mockResolvedValue(new Uint8Array(3));
  window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(4);
  expect(show).toHaveBeenLastCalledWith('blob:fixture');
  stop();
  expect(cache['demand'].size).toBe(0);
});
