import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../lib/api/client';
import { revision } from '../admin/revisions';
import { episodesPath, InconsistentOrder, loadAll, type AdminEpisode } from './catalogAdminApi';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const titleId = id(500);
const path = episodesPath(titleId);
const version = '9223372036854775807';
function snapshot(page: number, totalElements: number) {
  const start = page * 100;
  return {
    orderVersion: version,
    page: { page, size: 100, totalPages: Math.ceil(totalElements / 100), totalElements },
    items: Array.from({ length: Math.min(100, totalElements - start) }, (_, index) => ({
      id: id(start + index), titleId, ordinal: start + index + 1, version: '6'
    }))
  };
}

describe('Admin full-order reads', () => {
  it.each([0, 1, 100, 101, 200, 201])('pins every subsequent page for %i episodes', async count => {
    let page = 0;
    const request = vi.fn(async () => snapshot(page++, count));
    const data = await loadAll<AdminEpisode>({ request } as unknown as ApiClient, path);
    expect(data.items).toHaveLength(count);
    expect(data.orderVersion).toBe(version);
    expect(request).toHaveBeenCalledTimes(Math.max(1, Math.ceil(count / 100)));
    for (let i = 1; i < page; i++) expect(request).toHaveBeenNthCalledWith(i + 1,
      path + '?page=' + i + '&size=100&expectedOrderVersion=' + version, expect.objectContaining({ authenticated: true }));
  });

  it('keeps positive, ascending ordinals with gaps across pages', async () => {
    const first = snapshot(0, 101);
    first.items.forEach((item, index) => {
      item.ordinal = 1 + 2 * index;
    });
    const second = snapshot(1, 101);
    second.items[0].ordinal = 204;
    const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const result = await loadAll<AdminEpisode>({ request } as unknown as ApiClient, path);
    expect(result.items.map(item => item.ordinal)).toEqual([...first.items.map(item => item.ordinal), 204]);
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 31])('rejects invalid episode ordinal %s', async ordinal => {
    const first = snapshot(0, 1);
    first.items[0].ordinal = ordinal;
    const request = vi.fn().mockResolvedValue(first);
    await expect(loadAll<AdminEpisode>({ request } as unknown as ApiClient, path))
      .rejects.toBeInstanceOf(InconsistentOrder);
  });

  it.each(['version', 'parent', 'ordinal', 'repeated', 'duplicate', 'offset', 'total', 'size', 'missing'])(
    'rejects mixed pages on %s drift', async kind => {
      const second = snapshot(1, 101);
      if (kind === 'version') second.orderVersion = '6';
      if (kind === 'parent') second.items[0].titleId = id(600);
      if (kind === 'ordinal') second.items[0].ordinal = 99;
      if (kind === 'repeated') second.items[0].ordinal = 100;
      if (kind === 'duplicate') second.items[0].id = id(42);
      if (kind === 'offset') second.page.page = 0;
      if (kind === 'total') second.page.totalElements = 102;
      if (kind === 'size') second.page.size = 99;
      if (kind === 'missing') second.items = [];
      const request = vi.fn().mockResolvedValueOnce(snapshot(0, 101)).mockResolvedValueOnce(second);
      await expect(loadAll<AdminEpisode>({ request } as unknown as ApiClient, path))
        .rejects.toBeInstanceOf(InconsistentOrder);
    });

  it.each([0, -1, 1.1, '01', '1 ', '+1', '-1', '9223372036854775808', '', null, undefined])(
    'refuses untrusted revision %s', value => {
      expect(() => revision(value)).toThrow();
    });
});
