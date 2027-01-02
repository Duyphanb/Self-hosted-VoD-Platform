import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import { Editor } from './Editor';

const { request, upload } = vi.hoisted(() => ({ request: vi.fn(), upload: vi.fn() }));
vi.mock('../../auth/AuthContext', () => {
  const client = { request, upload, getAuthenticationSnapshot: () => ({ generation: 1, userId: 'admin' }) };
  return { useApiClient: () => client, useAuth: vi.fn() };
});
vi.mock('./Review', () => ({ Review: () => null }));

const id = '5f1e2d3c-4b5a-4968-8776-655443322110';
const episode = { id: 'ep', titleId: 'movie', ordinal: 1, currentReadyAssetId: id, activationGeneration: '7' } as AdminEpisode;
const base = '/admin/video-assets/' + id;
const decision = { videoAssetId: id, episodeId: 'ep', titleId: 'movie', ordinal: 1, activationGeneration: '7',
  attempt: '1', setRevision: '3', reviewRevision: '5', status: 'PENDING' };
const track = { id: '22595812-3333-4141-8832-222222222222', label: 'B', forced: false, byteLength: 124,
  rightsRootId: '73333333-aaaa-4111-8000-666666666666', blockedReason: 'HARD_OVERLAY' };
const list = { ...decision, hardCleanupRequired: true, tracks: [track], previewTrackIds: [] };
const preview = { ...decision, hlsManifestUrl: '/hls/admin/video-assets/' + id + '/master.m3u8',
  durationSeconds: 20, tracks: [] };
const renderEditor = (editable = true) => render(<Editor episode={episode} report={vi.fn()}
  refresh={vi.fn(async () => undefined)} busy={false} setBusy={vi.fn()} editable={editable} />);

beforeEach(() => {
  request.mockReset();
  upload.mockReset();
});

it.each(['SRT', 'VTT'])('binds a direct %s import to the selected version without a batch row', async format => {
  const empty = { ...list, tracks: [], hardCleanupRequired: false };
  request.mockImplementation(async path => path === base + '/subtitles' ? empty
    : path === base + '/preview' ? preview : decision);
  upload.mockRejectedValueOnce(new ApiRequestError(400, null));
  renderEditor();
  const field = await screen.findByLabelText(/Thêm phụ đề cho bản này/);
  const raw = format === 'SRT' ? '1\n00:00:00,000 --> 00:00:01,000\nB\n'
    : 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nB\n';
  const file = new File([raw], 'local.' + format.toLowerCase());
  file.arrayBuffer = async () => new TextEncoder().encode(raw).buffer;
  fireEvent.change(field, { target: { files: [file] } });
  if (format === 'VTT') fireEvent.click(screen.getByLabelText('Chữ trên hình'));
  fireEvent.change(screen.getByLabelText('Bản dựng đã đối chiếu'), { target: { value: 'B' } });
  fireEvent.change(screen.getByLabelText('Nguồn và quyền sử dụng'), { target: { value: 'test' } });
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Xác nhận thêm/ }));
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(upload).toHaveBeenCalledWith(base + '/subtitles', expect.any(FormData), expect.objectContaining({ method: 'POST' }));
  expect(JSON.parse(upload.mock.calls[0][1].get('metadata'))).toMatchObject({
    expectedActivationGeneration: '7', setRevision: '3', reviewRevision: '5', sourceFormat: format,
    forced: format === 'VTT', rightsNote: 'test'
  });
});

async function stopped(editable = true) {
  request.mockResolvedValueOnce(list).mockResolvedValueOnce(decision)
    .mockRejectedValueOnce(new ApiRequestError(404, null));
  renderEditor(editable);
  const manage = await screen.findByText('Quản lý tệp và quyền nguồn');
  request.mockClear().mockResolvedValueOnce(decision).mockResolvedValueOnce(list);
  fireEvent.click(manage);
  return screen.findByText('Xác nhận xóa B');
}

it('removes blocked sidecars without Preview and verifies the next set before confirming cleanup', async () => {
  const remove = await stopped();
  const next = { ...decision, setRevision: '4', reviewRevision: '6' };
  request.mockResolvedValueOnce(decision).mockResolvedValueOnce(list).mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(next).mockResolvedValueOnce({ ...list, ...next, tracks: [] });
  fireEvent.click(remove);
  await screen.findByText('Đã đọc lại bộ 4 · lần duyệt 6.');
  const [url, options] = request.mock.calls[4];
  expect(url).toContain(base + '/subtitles/' + track.id + '?');
  expect(url).toContain('expectedActivationGeneration=7');
  expect(options).toMatchObject({ method: 'DELETE' });
  expect(screen.queryByText('Xác nhận xóa B')).toBeNull();
  expect(request.mock.calls.some(([path]) => path.includes('preview'))).toBe(false);
});

it('revokes shared rights even on a pending set with failed media, without downloading cues', async () => {
  expect(await stopped(false)).toBeDisabled();
  const revoked = { ...decision, status: 'REVOKED', reviewRevision: '6' };
  request.mockResolvedValueOnce(decision).mockResolvedValueOnce(list)
    .mockResolvedValueOnce(revoked).mockResolvedValueOnce(revoked);
  fireEvent.click(screen.getByLabelText('Thu hồi quyền nguồn B'));
  fireEvent.change(screen.getByLabelText('Lý do thu hồi'), { target: { value: 'Nguồn B' } });
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thu hồi và ngừng phát hành' }));
  await screen.findByText('Đã thu hồi Vietsub.');
  expect(request.mock.calls[4][1]).toMatchObject({ method: 'PUT', json: {
    scope: 'SHARED_RIGHTS', rightsRootIds: [track.rightsRootId], expectedActivationGeneration: '7'
  } });
  expect(request.mock.calls.every(([path]) => [base + '/vietsub-review', base + '/subtitles'].includes(path))).toBe(true);
});

it.each(['denied', 'generation', 'inventory'])('stops before deleting on %s drift after Preview failure', async fault => {
  const remove = await stopped();
  if (fault === 'denied') request.mockRejectedValueOnce(new ApiRequestError(403, null));
  if (fault === 'generation') request.mockResolvedValueOnce({ ...decision, activationGeneration: '8' });
  if (fault === 'inventory') request.mockResolvedValueOnce(decision).mockResolvedValueOnce({ ...list, setRevision: '4' });
  fireEvent.click(remove);
  await screen.findByText(/Dữ liệu đã thay đổi/);
  expect(screen.queryByText('Xác nhận xóa B')).toBeNull();
  expect(request.mock.calls.every(([, options]) => !options.method)).toBe(true);
  if (fault === 'denied') expect(screen.queryByText('Quản lý tệp và quyền nguồn')).toBeNull();
});

it('keeps retired versions off all media endpoints while preserving withdrawal and deletion', async () => {
  request.mockResolvedValueOnce(decision).mockResolvedValueOnce(list);
  render(<Editor episode={episode} report={vi.fn()} refresh={vi.fn(async () => undefined)}
    busy={false} setBusy={vi.fn()} editable managementOnly />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Quản lý tệp và quyền nguồn'));
  await screen.findByLabelText('Thu hồi quyền nguồn B');
  expect(screen.getByText('Xác nhận xóa B')).toBeEnabled();
  expect(screen.queryByText('Đọc lại và mở xem trước')).toBeNull();
  expect(request.mock.calls.map(([path]) => path)).toEqual([base + '/vietsub-review', base + '/subtitles']);
});
