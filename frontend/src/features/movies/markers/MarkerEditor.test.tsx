import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import VietsubPanel from '../vietsub/VietsubPanel';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../auth/AuthContext', () => {
  const client = { request, getAuthenticationSnapshot: () => ({ generation: 1, userId: 'admin' }) };
  return { useApiClient: () => client, useAuth: vi.fn() };
});
vi.mock('../vietsub/Preview', () => ({ Preview: () => <p>HLS</p> }));

const id = '5f1e2d3c-4b5a-4968-8776-655443322110';
const episode = { id: 'ep', titleId: 'movie', ordinal: 1, currentReadyAssetId: id,
  activationGeneration: '7', status: 'PUBLISHED' } as AdminEpisode;
const versions = { current: id, episodes: [episode], options: [
  { id, active: true, name: 'Bản A', summary: 'Mùa hè' }
], switchTo: vi.fn() };
const base = '/admin/video-assets/' + id;
const cut = { videoAssetId: id, episodeId: 'ep', titleId: 'movie', ordinal: 1, activationGeneration: '7',
  attempt: '1', setRevision: '3', reviewRevision: '5', status: 'PENDING', tracks: [] };
const empty = { ...cut, revision: '0', confirmedRevision: '0', active: true, orderVersion: '1',
  playableEndMs: 24100, sourceStreams: [], chapterCandidates: { status: 'FOUND',
    chapters: [{ label: 'Đường về', timeMs: 24099 }] } };
const draft = { chapters: [], revision: '1', attempt: '1', activationGeneration: '7' };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const read = (mode: 'preview' | 'markers' = 'markers') =>
  render(<VietsubPanel title="Mùa hè" movieStatus="PUBLISHED" versions={versions} episodes={[episode]}
    initial={episode} close={vi.fn()} refresh={vi.fn()} mode={mode} />);

beforeEach(() => {
  request.mockReset().mockImplementation(async path => {
    if (path === base + '/subtitles') return { ...cut, hardCleanupRequired: false, previewTrackIds: [] };
    if (path === base + '/vietsub-review') return cut;
    if (path === base + '/preview') return { ...cut, durationSeconds: 25,
      hlsManifestUrl: '/hls/admin/video-assets/' + id + '/master.m3u8' };
    if (path === base + '/markers') return empty;
    throw new Error('Unexpected request');
  });
});

it('keeps an unsaved edit on conflict and opens Preview once across marker reads', async () => {
  read();
  fireEvent.click(await screen.findByRole('button', { name: /Thay danh sách đang sửa/ }));
  const label = screen.getByLabelText('Tên chương 1');
  expect(label).toHaveValue('Đường về');
  expect(screen.getByRole('button', { name: 'Xem thử' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Duyệt phụ đề' })).toBeDisabled();
  fireEvent.change(label, { target: { value: 'Chuyến cuối' } });
  request.mockRejectedValueOnce(new ApiRequestError(409, null));
  click('Lưu nháp mốc');
  await screen.findByText(/Nội dung đang sửa vẫn được giữ/);
  expect(label).toHaveValue('Chuyến cuối');
  click('Tải lại mốc');
  click('Quay lại');
  expect(label).toHaveValue('Chuyến cuối');
  click('Tải lại mốc');
  click('Đồng ý');
  await screen.findByText('Đã tải lại mốc.');
  expect(screen.queryByLabelText('Tên chương 1')).toBeNull();
  expect(request.mock.calls.filter(([path]) => path.endsWith('/preview'))).toHaveLength(1);
  expect(request.mock.calls.filter(([, options]) => options.method)).toHaveLength(1);
});

it('requires an explicit empty confirmation on a published cut even after a lost PUT response', async () => {
  read();
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo nháp rỗng' }));
  request.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce({ ...empty, revision: '1', draft });
  click('Lưu nháp mốc');
  const confirm = await screen.findByRole('button', { name: 'Xác nhận nháp mốc' });
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/Mình muốn bỏ toàn bộ/));
  fireEvent.click(confirm);
  expect(screen.getByText(/Thay đổi có hiệu lực ngay/)).toBeVisible();
  expect(request.mock.calls.filter(([, options]) => options.method)).toHaveLength(1);
  request.mockResolvedValueOnce({ ...empty, revision: '2', confirmedRevision: '1', origin: 'OWN',
    confirmed: { chapters: [], revision: '1' } });
  click('Đồng ý');
  await screen.findByText('Đã xác nhận mốc.');
  expect(request.mock.calls.at(-1)).toMatchObject([base + '/markers/confirm', {
    method: 'POST', singleAttempt: true, json: { revision: '1', attempt: '1', activationGeneration: '7' }
  }]);
});

it('blocks edits without a verified HLS end and stops on revoked access', async () => {
  read();
  await screen.findByRole('button', { name: 'Tạo nháp rỗng' });
  request.mockResolvedValueOnce({ ...empty, playableEndMs: undefined });
  click('Tải lại mốc');
  await screen.findByText(/Chưa xác minh được thời lượng HLS/);
  expect(screen.queryByRole('button', { name: 'Lưu nháp mốc' })).toBeNull();
  request.mockRejectedValueOnce(new ApiRequestError(403, null));
  click('Tải lại mốc');
  await waitFor(() => expect(screen.queryByText('HLS')).toBeNull());
});
