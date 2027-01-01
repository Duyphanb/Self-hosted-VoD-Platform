import { revisionText as r } from '../../strings/revision';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../app/AppRoutes';
import { ApiClient } from '../../lib/api/client';
import { order as position } from '../../strings/order';
import { vietnameseStrings as strings } from '../../strings/vi';
import { installCookieSession } from '../../test/cookieSession';
import { jsonResponse } from '../../test/http';
import { createTestQueryClient } from '../../test/queryClient';
import { AuthProvider } from '../auth/AuthContext';
import { createAuthSession } from '../auth/authStorage';
import { editorial as t } from './editorialStrings';
import type { Collection, Home } from './editorialApi';

const base = '/admin/collections';
const homePath = '/admin/home-editorial';
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const item: Collection = {
  id: uuid(10), name: 'Ngày hè', description: '', titleIds: [uuid(1), uuid(2), uuid(3), uuid(4)],
  status: 'DRAFT', revision: '9007199254740993', homeRevision: '6'
};
const home: Home = { revision: '6', defaultConsumed: false, heroTitleIds: [uuid(1), uuid(2)], pinIds: [] };
const detail = `${base}/${item.id}`;
const titles = ['Mùa mưa', 'Trăng lên', 'Gió biển', 'Hoa nở'].map((title, index) => ({
  version: '3', id: uuid(index + 1), title, status: index === 2 ? 'DRAFT' : 'PUBLISHED', releaseYear: null,
  description: '', genres: [], partLabel: null, posterUrl: null, slug: 'title-' + index,
  contentType: index === 1 ? 'TV_SEASON' : 'MOVIE', episodeCount: 1, playableEpisodeCount: 1, availability: 'PLAYABLE'
}));
const visible = [titles[0], { ...titles[1], playableEpisodeCount: 0, availability: 'UNAVAILABLE' }];
const request = vi.fn<typeof fetch>();
const writes = vi.fn<(path: string, method: string, body: unknown) => Response>();
const get = vi.fn<(path: string, params: URLSearchParams) => Response | undefined>();

function listing(items = [item]) {
  return jsonResponse({ items, page: 0, size: 20, totalElements: items.length });
}

function fail(status: number) {
  return jsonResponse({ status, code: 'EDITORIAL_REVISION_CONFLICT', message: 'Conflict',
    timestamp: '2026-12-24T00:00:00Z' }, status);
}

function open(path: string, admin = true) {
  installCookieSession(createAuthSession({
    user: { id: uuid(50), roles: [admin ? 'ROLE_ADMIN' : 'ROLE_USER'], displayName: 'An', email: 'an@example.test' },
    accessToken: 'synthetic', expiresInSeconds: 900
  }), window.localStorage);
  const cache = createTestQueryClient();
  const router = createMemoryRouter([{
    path: '*',
    element: <QueryClientProvider client={cache}>
      <AuthProvider redirectToLogin={vi.fn()}><AppRoutes /></AuthProvider>
    </QueryClientProvider>
  }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, cache };
}

beforeEach(() => {
  get.mockReset();
  writes.mockReset();
  request.mockReset().mockImplementation(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url), 'http://localhost');
    const path = pathname.replace('/api/v1', '');
    if (!new Headers(init?.headers).has('Authorization')) return fail(401);
    if (path === '/admin/editor-drafts') {
      const payload = init?.method === 'PUT' ? JSON.parse(String(init.body)).payload : null;
      return jsonResponse({ version: payload ? '1' : '0', savedAt: payload ? '2027-01-01T00:00:00Z' : null, payload });
    }
    if (init?.method && init.method !== 'GET') return writes(path, init.method, JSON.parse(String(init.body)));
    const custom = get(path, searchParams);
    if (custom) return custom;
    if (path === detail) return jsonResponse(item);
    if (path === base) return listing([{ ...item, status: 'PUBLISHED' }]);
    if (path === homePath) return jsonResponse(home);
    if (path === '/titles' || path === '/admin/titles') {
      const items = path === '/titles' ? visible : titles;
      return jsonResponse({ items, page: { page: 0, size: 100, totalElements: items.length, totalPages: 1 } });
    }
    return fail(404);
  });
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Admin editorial workflows', () => {
  it('refuses non-admin access before listing', async () => {
    open(base, false);
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeVisible();
    expect(request).not.toHaveBeenCalled();
  });

  it('lists by status with zero-based API paging and retains filters through the editor', async () => {
    get.mockImplementation((path, params) => path === base ? jsonResponse({
      items: [item], page: Number(params.get('page')), size: 20, totalElements: 35
    }) : undefined);
    const { router } = open(base + '?page=2&status=DRAFT');
    const link = await screen.findByRole('link', { name: item.name }, { timeout: 5_000 });
    expect(Object.fromEntries(get.mock.calls[0][1])).toEqual({ page: '1', size: '20', status: 'DRAFT' });
    fireEvent.click(link);
    fireEvent.click(await screen.findByRole('link', { name: t.back }));
    await waitFor(() => expect(router.state.location.pathname).toBe(base));
    fireEvent.change(await screen.findByLabelText(strings.admin.status), { target: { value: 'ARCHIVED' } });
    await waitFor(() => expect(router.state.location.search).toBe('?status=ARCHIVED'));
    expect(Object.fromEntries(get.mock.calls[get.mock.calls.length - 1][1])).toEqual({ page: '0', size: '20', status: 'ARCHIVED' });
  });

  it('creates a trimmed draft, counts Unicode scalars and permits empty membership', async () => {
    const draft = { ...item, name: '🍀'.repeat(100), titleIds: [] };
    writes.mockImplementation(() => jsonResponse(draft, 201));
    get.mockImplementation(path => path === detail ? jsonResponse(draft) : undefined);
    open(base + '/new');
    const input = await screen.findByLabelText(t.name);
    const save = screen.getByRole('button', { name: t.saveDraft });
    fireEvent.change(input, { target: { value: draft.name + 'x' } });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: ' ' + draft.name + ' ' } });
    fireEvent.click(save);
    expect(await screen.findByRole('button', { name: t.publish })).toBeDisabled();
    expect(writes).toHaveBeenCalledWith(base, 'POST', { name: draft.name, description: '', titleIds: [] });
  });

  it('shows published-shell, draft and release warnings and saves the full order with its exact revision', async () => {
    const order = [uuid(2), uuid(1), uuid(3), uuid(4)];
    writes.mockImplementation(() => jsonResponse({ ...item, titleIds: order, revision: '9007199254740994' }));
    const { cache } = open(detail);
    expect(await screen.findByText(t.hiddenDraft)).toBeVisible();
    cache.setQueryData(['editorial', 'hero'], []);
    expect(screen.getByText(t.hiddenRelease)).toBeVisible();
    expect(screen.getByText(t.visible(2), { exact: false })).toBeVisible();
    expect(screen.queryByText(t.noVideo)).toBeNull();
    const up = screen.getByRole('button', { name: t.action(strings.admin.up, 'Trăng lên', 2) });
    up.focus();
    fireEvent.click(up);
    expect(up).toHaveFocus();
    expect(up).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText(t.moved('Trăng lên', 1, 4))).toBeInTheDocument();
    fireEvent.click(up);
    expect(screen.getByRole('button', { name: t.publish })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: t.saveDraft }));
    expect(await screen.findByText(t.saved)).toBeVisible();
    expect(writes).toHaveBeenCalledWith(detail, 'PUT', {
      name: item.name, description: '', titleIds: order, expectedRevision: item.revision
    });
    expect(cache.getQueryState(['editorial', 'hero'])?.isInvalidated).toBe(true);
  });

  it.each([detail, base + '/home'])('uses the admin page for posters and matching names at %s', async path => {
    const version = uuid(91);
    const poster = (id: string, prefix: string) => ({
      version, variants: [{ id: 'p192', width: 192, height: 288, byteLength: 3,
        path: `${prefix}/titles/${id}/images/poster/${version}/p192` }]
    });
    const twins = titles.slice(0, 2).map((title, index) => ({
      ...title, title: 'Chuyến tàu', releaseYear: 2024, slug: index ? 'chuyen-tau-b' : 'chuyen-tau-a',
      status: index ? 'PUBLISHED' : 'DRAFT', posterImage: poster(title.id, index ? '' : '/admin')
    }));
    get.mockImplementation(url => {
      if (url === detail) return jsonResponse({ ...item, titleIds: home.heroTitleIds });
      if (url !== '/admin/titles' && url !== '/titles') return;
      const items = url === '/admin/titles' ? twins : [twins[1]];
      return jsonResponse({ items, page: { page: 0, size: 100, totalElements: items.length, totalPages: 1 } });
    });
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private observeBox: (items: { isIntersecting: boolean }[]) => void) {}
      observe() { this.observeBox([{ isIntersecting: true }]); }
      disconnect() {}
    });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: () => 'blob:private-poster', revokeObjectURL: vi.fn()
    }));
    const read = vi.spyOn(ApiClient.prototype, 'readBounded').mockResolvedValue(new Uint8Array(3));
    open(path);
    expect(await screen.findByText(t.hiddenDraft)).toBeVisible();
    const list = screen.getByRole('region', { name: new RegExp(path === detail ? t.members : t.hero) });
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first).toHaveTextContent('Chuyến tàu (2024)');
    expect(first).toHaveTextContent(t.titleCode(twins[0].slug));
    expect(first).toHaveTextContent(strings.catalog.draft);
    await waitFor(() => expect(first.querySelector('img')).toHaveAttribute('src', 'blob:private-poster'));
    expect(second).toHaveTextContent(t.titleCode(twins[1].slug));
    expect(second).toHaveTextContent(strings.catalog.published);
    expect(second.querySelector('img')).toBeNull();
    expect(read.mock.calls.map(([path]) => path)).toEqual([twins[0].posterImage.variants[0].path]);
    expect(get.mock.calls.filter(([url]) => url.startsWith('/admin/titles'))).toHaveLength(1);
    const name = t.action(strings.admin.down, 'Chuyến tàu (2024) · chuyen-tau-a', 1);
    const down = within(first).getByRole('button', { name });
    expect(down).toHaveAccessibleDescription(`${position.target(2, 2)} ${position.manual}`);
    down.focus();
    fireEvent.click(down);
    expect(down).toHaveFocus();
    expect(down).toHaveAttribute('aria-disabled', 'true');
    expect(within(list).getAllByRole('listitem')[1]).toBe(first);
    expect(first).toHaveTextContent(position.position(2, 2));
    expect(writes).not.toHaveBeenCalled();
  });

  it('previews the chosen title and adds it only on request without saving or publishing', async () => {
    open(base + '/new');
    const picker = await screen.findByLabelText(t.chooseTitle);
    const option = await within(picker).findByRole('option', { name: 'Gió biển · title-2' });
    fireEvent.change(picker, { target: { value: titles[2].id } });
    expect(screen.getByText(t.noMembers)).toBeVisible();
    expect(screen.getByText(t.titleCode(titles[2].slug))).toBeVisible();
    expect(screen.getByText(strings.catalog.draft)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: t.add }));
    expect(option).not.toBeInTheDocument();
    expect(picker).toHaveFocus();
    expect(screen.getByText(t.hiddenDraft)).toBeVisible();
    expect(screen.getByText(position.position(1, 1))).toBeVisible();
    expect(writes).not.toHaveBeenCalled();
  });

  it.each([detail, base + '/home'])('counts empty series but not unreleased Browse movies at %s', async path => {
    const published = titles.map(title => ({ ...title, status: 'PUBLISHED' }));
    const unavailable = { playableEpisodeCount: 0, availability: 'UNAVAILABLE' };
    const browse = [
      published[0], { ...published[1], ...unavailable, episodeCount: 0 },
      published[2], { ...published[3], ...unavailable }
    ];
    get.mockImplementation(url => {
      if (url === homePath) return jsonResponse({
        ...home, defaultConsumed: true, heroTitleIds: item.titleIds, pinIds: [item.id]
      });
      if (url !== '/titles' && url !== '/admin/titles') return;
      return jsonResponse({
        items: url === '/titles' ? browse : published,
        page: { page: 0, size: 100, totalElements: 4, totalPages: 1 }
      });
    });
    open(path);
    expect(await screen.findByText(`${t.visible(3)} ${t.tooFew}`)).toBeVisible();
    const list = screen.getByRole('region', { name: new RegExp(path === detail ? t.members : t.hero) });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[3]).toHaveTextContent(t.hiddenRelease);
    expect(rows[1]).not.toHaveTextContent(t.hiddenRelease);
    if (path === detail) expect(within(list).queryByText(t.noVideo)).toBeNull();
    else expect(rows[1]).toHaveTextContent(t.noVideo);
    expect(writes).not.toHaveBeenCalled();
  });

  it('checks the current entity and Home revisions on publish and unpublish, then guards unsaved edits', async () => {
    writes.mockImplementationOnce(() => jsonResponse({ ...item, status: 'PUBLISHED', revision: '8', homeRevision: '7' }))
      .mockImplementationOnce(() => jsonResponse({ ...item, revision: '9', homeRevision: '8' }));
    open(detail);
    fireEvent.click(await screen.findByRole('button', { name: t.publish }));
    fireEvent.click(await screen.findByRole('button', { name: t.unpublish }));
    expect(await screen.findByRole('button', { name: t.publish })).toBeVisible();
    expect(writes.mock.calls).toEqual([
      [detail + '/publish', 'POST', { expectedRevision: item.revision, expectedHomeRevision: '6' }],
      [detail + '/unpublish', 'POST', { expectedRevision: '8', expectedHomeRevision: '7' }]
    ]);
    fireEvent.change(screen.getByLabelText(t.name), { target: { value: 'Chưa lưu' } });
    fireEvent.click(screen.getByRole('link', { name: t.back }));
    fireEvent.click(await screen.findByRole('button', { name: strings.catalog.keepEditing }));
    expect(screen.getByLabelText(t.name)).toHaveValue('Chưa lưu');
  });

  it('prevents duplicate creates and treats a lost response as an uncertain outcome', async () => {
    writes.mockImplementation(() => fail(503));
    open(base + '/new');
    const input = await screen.findByLabelText(t.name);
    fireEvent.change(input, { target: { value: 'Một lần' } });
    const form = input.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(await screen.findByText(r.unknown)).toBeVisible();
    expect(screen.getByRole('button', { name: t.saveDraft })).toBeDisabled();
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it('requires archive confirmation and restores read-only membership without a pin write', async () => {
    writes.mockImplementationOnce(() => jsonResponse({ ...item, status: 'ARCHIVED', revision: '7', homeRevision: '9' }))
      .mockImplementationOnce(() => jsonResponse({ ...item, revision: '8', homeRevision: '9' }));
    open(detail);
    const trigger = await screen.findByRole('button', { name: strings.admin.archive });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: strings.common.cancel })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger).toHaveFocus();
    expect(writes).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: strings.admin.archive }));
    const restore = await screen.findByRole('button', { name: t.restore });
    expect(screen.getByLabelText(t.name)).toHaveAttribute('readonly');
    expect(screen.queryByLabelText(t.chooseTitle)).toBeNull();
    fireEvent.click(restore);
    expect(await screen.findByRole('button', { name: t.publish })).toBeEnabled();
    expect(writes.mock.calls).toEqual([
      [detail + '/archive', 'POST', { expectedRevision: item.revision, expectedHomeRevision: '6' }],
      [detail + '/restore', 'POST', { expectedRevision: '7', expectedHomeRevision: '9' }]
    ]);
  });

  it('keeps a stale edit until explicit reload and does not replay the rejected write', async () => {
    get.mockImplementationOnce(() => jsonResponse(item)).mockImplementation(path =>
      path === detail ? jsonResponse({ ...item, name: 'Bản mới', revision: '16' }) : undefined);
    writes.mockImplementation(() => fail(409));
    open(detail);
    fireEvent.change(await screen.findByLabelText(t.name), { target: { value: 'Bản đang sửa' } });
    const save = screen.getByRole('button', { name: t.saveDraft });
    fireEvent.click(save);
    const reload = await screen.findByRole('button', { name: r.reload });
    expect(screen.getByLabelText(t.name)).toHaveValue('Bản đang sửa');
    expect(save).toBeDisabled();
    fireEvent.click(reload);
    fireEvent.click(await screen.findByRole('radio', { name: t.name + ' · ' + r.latest }));
    fireEvent.click(screen.getByText(r.apply));
    expect(await screen.findByDisplayValue('Bản mới')).toBeVisible();
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it('saves Hero alone without consuming the pin default, then sends an explicit empty pin order', async () => {
    const reordered = { ...home, heroTitleIds: [uuid(2), uuid(1)], revision: '7' };
    writes.mockImplementationOnce(() => jsonResponse(reordered))
      .mockImplementationOnce(() => jsonResponse({ ...reordered, revision: '8', defaultConsumed: true }));
    open(base + '/home');
    expect(await screen.findByText(t.noVideo)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: t.action(strings.admin.down, 'Mùa mưa', 1) }));
    const save = screen.getByRole('button', { name: t.saveHome });
    fireEvent.click(save);
    await screen.findByText(t.saved);
    fireEvent.click(screen.getByLabelText(t.noDefault));
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByLabelText(t.noDefault)).toBeNull());
    expect(writes.mock.calls).toEqual([
      [homePath, 'PUT', { expectedHomeRevision: '6', heroTitleIds: reordered.heroTitleIds }],
      [homePath, 'PUT', { expectedHomeRevision: '7', pinIds: [] }]
    ]);
  });

  it('keeps the reordered pin on a 409 and locks both Home orders until explicit reload', async () => {
    const next: Collection = { ...item, id: uuid(11), name: 'Đêm đông', status: 'PUBLISHED' };
    const pinned = { ...home, pinIds: [item.id, next.id], defaultConsumed: true };
    get.mockImplementation(url => {
      if (url === homePath) return jsonResponse(pinned);
      if (url === base) return listing([{ ...item, status: 'PUBLISHED' }, next]);
    });
    writes.mockImplementation(() => fail(409));
    open(base + '/home');
    const up = await screen.findByRole('button', { name: t.action(strings.admin.up, next.name, 2) });
    up.focus();
    fireEvent.click(up);
    expect(up).toHaveFocus();
    expect(up).toHaveAccessibleDescription(`${position.first} ${position.manual}`);
    fireEvent.click(up);
    expect(writes).not.toHaveBeenCalled();
    const save = screen.getByRole('button', { name: t.saveHome });
    fireEvent.click(save);
    const reload = await screen.findByRole('button', { name: r.reload });
    expect(save).toBeDisabled();
    expect(up).toBeDisabled();
    expect(up).toHaveAccessibleName(t.action(strings.admin.up, next.name, 1));
    expect(screen.getByRole('button', { name: t.action(strings.admin.down, 'Mùa mưa', 1) })).toBeDisabled();
    fireEvent.click(reload);
    fireEvent.click(await screen.findByText(r.resetOrder));
    expect(await screen.findByRole('button', { name: t.action(strings.admin.up, next.name, 2) })).toBeEnabled();
    expect(writes.mock.calls).toEqual([[homePath, 'PUT', { expectedHomeRevision: '6', pinIds: [next.id, item.id] }]]);
  });

  it('resolves later catalog pages for selected members and stops as soon as all IDs are covered', async () => {
    get.mockImplementation((path, params) => {
      if (path === detail) return jsonResponse({ ...item, titleIds: [uuid(2)] });
      if (path !== '/titles' && path !== '/admin/titles') return;
      const page = Number(params.get('page'));
      return jsonResponse({
        items: [titles[page]], page: { page, size: 100, totalElements: 250, totalPages: 3 }
      });
    });
    open(detail);
    expect(await screen.findByText(t.visible(1), { exact: false })).toBeVisible();
    const pages = (path: string) => get.mock.calls.filter(([url]) => path === url).map(([, query]) => query.get('page'));
    expect(pages('/titles')).toEqual(['0', '1']);
    expect(pages('/admin/titles')).toEqual(['0', '1']);
    expect(screen.getByRole('button', { name: t.loadMore })).toBeEnabled();
  });

  it('previews a below-threshold pin, adds only published collections and clears on denied writes', async () => {
    writes.mockImplementation(() => fail(403));
    open(base + '/home');
    const option = await screen.findByRole('option', { name: item.name });
    const pins = screen.getByRole('region', { name: new RegExp(t.pins) });
    fireEvent.change(within(pins).getByLabelText(t.chooseCollection), { target: { value: item.id } });
    fireEvent.click(within(pins).getByRole('button', { name: t.add }));
    expect(option).not.toBeInTheDocument();
    expect(await within(pins).findByText(t.tooFew, { exact: false })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: t.saveHome }));
    expect(await screen.findByRole('heading', { name: strings.layout.accessForbidden })).toBeVisible();
    expect(writes).toHaveBeenCalledWith(homePath, 'PUT', { expectedHomeRevision: '6', pinIds: [item.id] });
    expect(screen.queryByLabelText(t.chooseTitle)).toBeNull();
  });
});
