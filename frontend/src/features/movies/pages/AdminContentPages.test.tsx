import { revisionText as r } from '../../../strings/revision';
import { onlineManager } from '@tanstack/react-query';
import { renderWithQueryClient } from '../../../test/queryClient';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { ApiRequestError } from '../../../lib/api/client';
import { studio } from '../../../strings/encodingStudio';
import { queue } from '../../../strings/encoding';
import { AdminEpisodesPage, AdminFranchisePage } from './AdminContentPages';

const { request, adminDetail } = vi.hoisted(() => ({ request: vi.fn(), adminDetail: vi.fn() }));
vi.mock('../../auth/AuthContext', () => ({ useApiClient: () => ({ request }) }));
vi.mock('../vietsub/Editor', () => ({ Editor: () => null }));
vi.mock('../adminMovieQueries', () => ({
  useAdminMovieDetail: () => ({ refetch: async () => ({}), data: {
    id: titleId, title: 'Mùa phim mẫu', contentType: 'TV_SEASON', slug: 'mua-mau', releaseYear: null, status: 'DRAFT',
    ...adminDetail()
  } })
}));

const franchiseId = '72e16f10-b677-4ce4-a1a0-bcfb1d255f82';
const titleId = '68375101-ddcd-44f4-8f8a-1fa286015857';
const secondTitleId = '70c76ea7-d948-4c5b-9a28-a2bbce7ba6ef';
const episodeId = '76232a44-744d-4bdf-b79f-550ac6b91bf5';
const page = { page: 0, size: 100, totalElements: 2, totalPages: 1 };
const emptyPage = { ...page, totalElements: 0, totalPages: 0 };
const single = { ...page, totalElements: 1 };

function renderPage(path: string) {
  return renderWithQueryClient(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/franchises/:franchiseId" element={<AdminFranchisePage />} />
        <Route path="/admin/titles/:movieId/episodes" element={<AdminEpisodesPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Franchise and episode administration', () => {
  beforeEach(() => {
    request.mockReset();
    adminDetail.mockReset();
  });

  it.each([
    ['DRAFT', 0, '0'], ['PUBLISHED', 0, '0'], ['PUBLISHED', 1, '1'], ['PUBLISHED', null, queue.missing]
  ] as const)('separates private READY from viewer releases for %s with %s playable', async (status, count, expected) => {
    adminDetail.mockReturnValue({ status, episodeCount: 2, playableEpisodeCount: 2 });
    const items = [episodeId, secondTitleId].map((id, i) => ({
      id, titleId, version: '2', ordinal: i + 1, status: i === 0 ? 'DRAFT' : status, videoStatus: 'READY', currentReadyAssetId: id
    }));
    request.mockImplementation(async (path: string) => {
      if (path.split('?')[0].endsWith('/episodes')) return { items, page, orderVersion: '8' };
      if (path !== '/titles/' + titleId || count === null) throw new TypeError('unavailable');
      return { id: titleId, title: 'Mùa phim mẫu', slug: 'mua-mau', description: 'Mùa phim', releaseYear: null,
        posterUrl: null, genres: [], status, contentType: 'TV_SEASON', partLabel: null, expectedEpisodeCount: null,
        episodeCount: 1, playableEpisodeCount: count, availability: count ? 'PLAYABLE' : 'UNAVAILABLE',
        completedPlayableEpisodeCount: 0, maturityRating: null, people: [], userRating: null, libraryStatus: null };
    });
    renderPage(`/admin/titles/${titleId}/episodes`);
    const label = await screen.findByText(studio.playable);
    await waitFor(() => expect(label.nextElementSibling?.textContent).toBe(expected));
    expect(screen.getByText(studio.created).nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText(studio.published).nextElementSibling).toHaveTextContent(status === 'DRAFT' ? '0' : '1');
    expect(request.mock.calls.filter(([path]) => path === '/titles/' + titleId)).toHaveLength(status === 'DRAFT' ? 0 : 1);
  });

  it('restores focus to the batch or exact episode after leaving Vietsub', async () => {
    const items = [episodeId, secondTitleId].map((id, i) => ({
      id, titleId, version: '2', ordinal: i + 1, status: 'PUBLISHED', videoStatus: 'READY', currentReadyAssetId: id
    }));
    request.mockResolvedValue({ items, page, orderVersion: '8' });
    renderPage(`/admin/titles/${titleId}/episodes`);
    await screen.findByRole('button', { name: 'Ghép tệp phụ đề' });
    for (const [name, index] of [['Ghép tệp phụ đề', 0], [/^Xem thử ·/, 1]] as const) {
      const opener = () => screen.getAllByRole('button', { name })[index];
      opener().focus();
      fireEvent.click(opener());
      expect(await screen.findByRole('heading', { name: 'Mùa phim mẫu', level: 1 })).toHaveFocus();
      const back = screen.getByRole('button', { name: 'Quay lại danh sách tập' });
      back.focus();
      fireEvent.click(back);
      expect(opener()).toHaveFocus();
    }
  });

  it('preserves the selected review on a transient error and drops it on a denied refresh', async () => {
    const episode = { id: episodeId, titleId, version: '2', ordinal: 1, status: 'DRAFT', currentReadyAssetId: secondTitleId };
    request.mockResolvedValueOnce({ items: [episode], page: single, orderVersion: '8' })
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockRejectedValueOnce(new ApiRequestError(403, null));
    const { queryClient } = renderPage(`/admin/titles/${titleId}/episodes?episode=${episodeId}&mode=review`);
    const back = await screen.findByRole('button', { name: 'Quay lại danh sách tập' });
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByRole('alert')).toHaveTextContent(strings.admin.loadError);
    expect(screen.getByRole('button', { name: 'Quay lại danh sách tập' })).toBe(back);
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(back).not.toBeInTheDocument());
    expect(screen.queryByRole('heading', { name: 'Mùa phim mẫu' })).not.toBeInTheDocument();
  });

  it('shows newest upload decisions and translated drop reasons in the admin episode list', async () => {
    const sourceStreams = [
      { index: 0, type: 'VIDEO', codec: 'h264', language: null, outcome: 'ENCODED', reason: null },
      { index: 1, type: 'AUDIO', codec: 'dts', language: 'eng', outcome: 'DROPPED', reason: 'AUDIO_TRACK_CAP' },
      { index: 2, type: 'SUBTITLE', codec: 'hdmv_pgs_subtitle', language: 'vie', outcome: 'DROPPED',
        reason: 'PGS_NOT_PRESERVED' }
    ];
    const item = { id: episodeId, titleId, version: '2', ordinal: 1, status: 'PUBLISHED', videoStatus: 'READY', sourceStreams };
    request.mockResolvedValueOnce({ items: [item], page: single, orderVersion: '8' });
    renderPage(`/admin/titles/${titleId}/episodes`);
    fireEvent.click(await screen.findByText(strings.admin.streams.summary));
    expect(screen.getByText(/#1 .*dts/)).toHaveTextContent(strings.admin.streams.reasons.AUDIO_TRACK_CAP);
    expect(screen.getByText(/#2 .*hdmv_pgs_subtitle/)).toHaveTextContent(strings.admin.streams.reasons.PGS_NOT_PRESERVED);
    expect(screen.getByText(/#2 .*hdmv_pgs_subtitle/)).not.toHaveTextContent(
      strings.admin.streams.reasons.UNSUPPORTED_CODEC
    );
    expect(screen.getByText(/#0 .*h264/)).toHaveTextContent(strings.admin.streams.outcomes.ENCODED);
  });

  it.each(['network', 'conflict'])('requires reconciliation after a %s failure without replaying', async kind => {
    const path = `/admin/titles/${titleId}/episodes`;
    const committed = { id: episodeId, titleId, version: '2', ordinal: 1, displayLabel: '1', status: 'ARCHIVED', videoStatus: null };
    const error = kind === 'network' ? new TypeError('lost') : new ApiRequestError(409, {
      code: 'EPISODE_LABEL_CONFLICT', status: 409, timestamp: '2026-01-01T00:00:00Z',
      message: 'taken', fieldErrors: [{ field: 'episodes[0].displayLabel', message: 'taken' }]
    });
    request.mockResolvedValueOnce({ items: [], page: emptyPage, orderVersion: '8' }).mockRejectedValueOnce(error)
      .mockResolvedValueOnce({ items: [committed], page: single, orderVersion: '8' });
    renderPage(path);
    const text = strings.bulk;
    fireEvent.click(await screen.findByRole('button', { name: text.open }));
    fireEvent.change(screen.getByLabelText(text.to), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: text.create(1) + '…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: text.create(1) }));
    expect(await screen.findByRole('alert')).toHaveTextContent(kind === 'network' ? text.unknown : text.conflict);
    expect(screen.getByRole('button', { name: text.create(1) + '…' })).toBeDisabled();
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: text.refresh }));
    expect(await screen.findByText(text.refreshed)).toBeVisible();
    expect(screen.getByRole('button', { name: text.create(1) + '…' })).toBeDisabled();
    expect(request).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByText(kind === 'network' ? r.confirm : r.apply));
    fireEvent.change(screen.getByLabelText(text.to), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(text.from), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: text.create(1) + '…' })).toBeEnabled();
  });

  it('refreshes even on cancel after a lost response and blocks reopening on stale data', async () => {
    let finish!: () => void;
    const empty = { items: [], page: emptyPage, orderVersion: '8' };
    request.mockResolvedValueOnce(empty).mockRejectedValueOnce(new TypeError('lost'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(empty); }));
    renderPage(`/admin/titles/${titleId}/episodes`);
    const text = strings.bulk;
    const open = await screen.findByRole('button', { name: text.open });
    fireEvent.click(open);
    fireEvent.change(screen.getByLabelText(text.to), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: text.create(1) + '…' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: text.create(1) }));
    await screen.findByText(text.unknown);
    onlineManager.setOnline(false);
    try {
      fireEvent.click(screen.getByRole('button', { name: strings.common.cancel }));
      expect(await screen.findByText(text.reconciling)).toBeVisible();
      expect(open).toBeDisabled();
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(open).toBeDisabled());
    finish();
    await waitFor(() => expect(open).toBeEnabled());
  });

  it('keeps a stale preview blocked if reloading after a type conflict fails', async () => {
    const text = strings.bulk;
    request.mockResolvedValueOnce({ items: [], page: emptyPage, orderVersion: '8' }).mockRejectedValueOnce(new ApiRequestError(409, {
      code: 'TITLE_CONTENT_TYPE_CONFLICT', status: 409, timestamp: '2026-01-01T00:00:00Z', message: 'changed'
    })).mockRejectedValueOnce(new TypeError('offline'));
    renderPage(`/admin/titles/${titleId}/episodes`);
    fireEvent.click(await screen.findByRole('button', { name: text.open }));
    fireEvent.change(screen.getByLabelText(text.to), { target: { value: '1' } });
    const open = screen.getByRole('button', { name: text.create(1) + '…' });
    fireEvent.click(open);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: text.create(1) }));
    expect(await screen.findByText(text.changed)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: text.refresh }));
    expect(await screen.findByText(strings.admin.loadError)).toBeVisible();
    expect(screen.getByText(text.changed)).toBeVisible();
    expect(open).toBeDisabled();
    expect(screen.getByLabelText(text.to)).toHaveValue('1');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('reorders a complete franchise, including a draft title', async () => {
    const franchise = { version: '1', id: franchiseId, name: 'Loạt mẫu', slug: 'loat-mau', status: 'PUBLISHED' };
    const first = { version: '2', id: titleId, title: 'Phần A', status: 'PUBLISHED' };
    const second = { version: '2', id: secondTitleId, title: 'Phần B', status: 'DRAFT' };
    const path = `/admin/franchises/${franchiseId}`;
    request.mockResolvedValueOnce({ franchise, orderVersion: '8', items: [first, second], page })
      .mockResolvedValueOnce({ franchise, orderVersion: '8', items: [first, second], page })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ franchise, orderVersion: '9', items: [second, first], page });
    renderPage(path);
    fireEvent.click(await screen.findByRole('button', { name: /^Lên · Phần B,/ }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(`${path}/titles/order`, {
      method: 'PUT', authenticated: true, json: { ids: [secondTitleId, titleId], expectedVersion: '8' }
    }));
    await waitFor(() => expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Phần B'));
  });

  it('blocks even when another reorder left the selected part in place', async () => {
    const franchise = { version: '1', id: franchiseId, name: 'Loạt mẫu', slug: 'loat-mau', status: 'PUBLISHED' };
    const thirdTitleId = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
    const first = { version: '2', id: titleId, title: 'Phần A', status: 'PUBLISHED' };
    const second = { version: '2', id: secondTitleId, title: 'Phần B', status: 'PUBLISHED' };
    const third = { version: '2', id: thirdTitleId, title: 'Phần C', status: 'PUBLISHED' };
    const threeItems = { ...page, totalElements: 3 };
    const path = `/admin/franchises/${franchiseId}`;
    // The page shows A, B, C; another admin has since swapped A and B on the server.
    request.mockResolvedValueOnce({ franchise, orderVersion: '8', items: [first, second, third], page: threeItems })
      .mockResolvedValue({ franchise, orderVersion: '9', items: [second, first, third], page: threeItems });
    renderPage(path);
    fireEvent.click(await screen.findByRole('button', { name: /^Lên · Phần C,/ }));
    expect(await screen.findByText(r.resetOrder)).toBeVisible();
    expect(request.mock.calls.some(([, options]) => options.method === 'PUT')).toBe(false);
  });

  it.each(['franchise', 'episodes'])('stops when the selected %s row has already moved', async target => {
    const series = target === 'franchise';
    const path = series ? `/admin/franchises/${franchiseId}` : `/admin/titles/${titleId}/episodes`;
    const franchise = { version: '1', id: franchiseId, name: 'Loạt mẫu', status: 'PUBLISHED' };
    const rows = [episodeId, secondTitleId, titleId, franchiseId].map((id, index) => ({
      id, version: '2', ...(series ? {} : { titleId }), status: 'DRAFT', title: 'Phần ' + index, name: 'Mục ' + index, videoStatus: null,
      ordinal: index + 1, displayLabel: null
    }));
    const meta = { ...(series ? { franchise } : {}), orderVersion: '8', page: { ...page, totalElements: 4 } };
    const moved = [rows[0], rows[2], rows[1], rows[3]].map((row, i) => ({ ...row, ordinal: i + 1 }));
    request.mockResolvedValueOnce({ ...meta, items: rows }).mockResolvedValue({ ...meta, items: moved });
    renderPage(path);
    const down = await screen.findAllByRole('button', { name: /^Xuống ·/ });
    expect(down[1]).toHaveTextContent('#3');
    fireEvent.click(down[1]);
    expect(await screen.findByText(/Vị trí đã thay đổi/)).toBeVisible();
    expect(screen.getAllByText(new RegExp(series ? 'Phần 1' : 'Mục 1')).length).toBeGreaterThan(1);
    expect(request.mock.calls.some(([, options]) => options.method === 'PUT')).toBe(false);
  });

  it.each(['franchise', 'episodes'])('shows actual %s positions when a reorder only closes gaps', async target => {
    const series = target === 'franchise';
    const path = series ? '/admin/franchises/' + franchiseId : '/admin/titles/' + titleId + '/episodes';
    const franchise = { version: '1', id: franchiseId, name: 'Loạt mẫu', status: 'PUBLISHED' };
    const list = (step: number) => ({
      ...(series ? { franchise } : {}), page, orderVersion: step === 2 ? '8' : '9',
      items: [episodeId, secondTitleId].map((id, i) => ({
        id, version: '2', status: 'DRAFT',
        ...(series ? { title: 'Phần ' + i, franchise: { id: franchiseId, order: step * (i + 1) } } :
          { titleId, displayLabel: 'SP' + i, ordinal: step * (i + 1), name: null, videoStatus: null })
      }))
    });
    request.mockResolvedValueOnce(list(2)).mockResolvedValue(list(1));
    renderPage(path);
    fireEvent.click((await screen.findAllByRole('button', { name: /^Xuống ·/ }))[0]);
    expect(await screen.findByText(/Thứ tự đã lưu 4.*→.*Thứ tự đã lưu 2/)).toHaveTextContent(secondTitleId);
    expect(screen.getByText(/Thứ tự đã lưu 2.*→.*Thứ tự đã lưu 1/)).toHaveTextContent(episodeId);
    expect(request.mock.calls.some(([, options]) => options.method === 'PUT')).toBe(false);
  });

  it('distinguishes an episode name containing the order of another upload link', async () => {
    const first = { id: episodeId, titleId, version: '2', ordinal: 1, displayLabel: null, name: 'Gặp lại · Thứ tự 2',
      status: 'DRAFT', videoStatus: null };
    const second = { ...first, id: secondTitleId, ordinal: 2, displayLabel: '1', name: 'Gặp lại' };
    request.mockResolvedValueOnce({ items: [first, second], page, orderVersion: '8' });
    const path = `/admin/titles/${titleId}/episodes`;
    renderPage(path);
    const prefix = 'Tải video lên · Mùa phim mẫu · ';
    expect(await screen.findByRole('link', { name: prefix + 'Tập 1 · Gặp lại · Thứ tự 2 · Mã phim mua-mau' }))
      .toHaveAttribute('href', path + '/' + first.id + '/video');
    expect(screen.getByRole('link', { name: prefix + 'Thứ tự 2 · Tập 1 · Gặp lại · Mã phim mua-mau' }))
      .toHaveAttribute('href', path + '/' + second.id + '/video');
  });

  it('edits an individual draft without offering direct publication and links to upload for that episode', async () => {
    const item = { id: episodeId, titleId, version: '2', ordinal: 1, name: 'Tập A', status: 'DRAFT', videoStatus: null };
    request.mockResolvedValueOnce({ items: [item], page: single, orderVersion: '8' })
      .mockResolvedValueOnce({ ...item, version: '3', status: 'DRAFT' })
      .mockResolvedValueOnce({ items: [{ ...item, version: '3', status: 'DRAFT' }],
        page: single, orderVersion: '8' });
    renderPage(`/admin/titles/${titleId}/episodes`);
    const row = await screen.findByRole('listitem');
    expect(within(row).getByRole('link', { name: 'Tải video lên · Mùa phim mẫu · Tập 1 · Tập A · Mã phim mua-mau' })).toHaveAttribute(
      'href', `/admin/titles/${titleId}/episodes/${episodeId}/video`
    );
    fireEvent.click(within(row).getByRole('button', { name: 'Sửa' }));
    expect(within(screen.getByLabelText('Trạng thái')).queryByRole('option', { name: 'Đã xuất bản' })).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Tập A'), { target: { value: 'Tập B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(`/admin/episodes/${episodeId}`, {
      method: 'PUT', authenticated: true,
      json: { expectedVersion: '2', displayLabel: null, name: 'Tập B', synopsis: null, status: 'DRAFT' }
    }));
    expect(screen.queryByText('Đã xuất bản')).toBeNull();
  });

  it.each(['franchise', 'episode'])('moves focus to the heading after archiving a %s', async target => {
    const franchise = { version: '1', id: franchiseId, name: 'Loạt mẫu', slug: 'loat-mau', status: 'PUBLISHED' };
    const item = { id: episodeId, titleId, version: '2', ordinal: 1, name: 'Tập A', status: 'PUBLISHED', videoStatus: null };
    const isFranchise = target === 'franchise';
    request.mockResolvedValueOnce(isFranchise ? { franchise, items: [], page: emptyPage, orderVersion: '8' } : { items: [item], page: single, orderVersion: '8' })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(isFranchise
        ? { franchise: { ...franchise, status: 'ARCHIVED' }, items: [], page: emptyPage, orderVersion: '8' }
        : { items: [{ ...item, status: 'ARCHIVED' }], page: single, orderVersion: '8' });
    renderPage(isFranchise ? `/admin/franchises/${franchiseId}` : `/admin/titles/${titleId}/episodes`);

    const trigger = await screen.findByRole('button', { name: strings.admin.archive });
    trigger.focus();
    fireEvent.click(trigger);
    let dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: strings.common.cancel }));
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: strings.admin.archive }));
    await waitFor(() => expect(screen.getByRole('heading', {
      level: 1, name: isFranchise ? franchise.name : 'Mùa phim mẫu'
    })).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: strings.admin.archive })).not.toBeInTheDocument();
    expect(request).toHaveBeenCalledWith(
      isFranchise ? `/admin/franchises/${franchiseId}?expectedVersion=1` : `/admin/episodes/${episodeId}?expectedVersion=2`,
      expect.objectContaining({ method: 'DELETE' })
    );
  });
});
