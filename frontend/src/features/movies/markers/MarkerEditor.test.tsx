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

it('keeps valid drafts independent when another destination already has its own set', async () => {
  const ids = [1, 2, 3].map(i => '00000000-0000-4000-a000-' + String(i).padStart(12, '0'));
  const source = { ...empty, revision: '2', confirmedRevision: '1', origin: 'OWN',
    confirmed: { chapters: [{ label: 'Ga cuối', timeMs: 600 }], revision: '1' } };
  const states = ids.map((asset, i) => ({ ...i === 1 ? source : empty, videoAssetId: asset, active: false }));
  const assets = ids.map(asset => ({ id: asset, titleId: episode.titleId, episodeId: episode.id,
    active: false, candidate: true, retired: false, status: 'READY' }));
  const saved = new Set<string>();
  const preview = (ms: number) => ({ ...draft, revision: '0', chapters: [{ label: 'Ga cuối', timeMs: ms }] });
  const normal = request.getMockImplementation()!;
  request.mockImplementation(async (path, options) => {
    if (path === base + '/markers') return source;
    if (path.startsWith('/admin/video-assets?')) return { items: assets,
      page: { page: 0, size: 100, totalElements: 3, totalPages: 1 } };
    const index = ids.findIndex(asset => path.includes(asset));
    if (index < 0) return normal(path, options);
    const state = states[index];
    const plan = preview(600 + (index === 0 ? -300 : 300));
    const result = { ...state, revision: '1', draft: { ...plan, revision: '1' } };
    if (path.endsWith('/copy-plan')) return plan;
    if (path.endsWith('/copy')) {
      saved.add(ids[index]);
      if (index === 2) throw new Error('response lost');
      return result;
    }
    return saved.has(ids[index]) ? result : state;
  });
  read();
  fireEvent.click(await screen.findByText('Sao chép mốc đã xác nhận'));
  fireEvent.change(screen.getByLabelText('Tập đích'), { target: { value: episode.id } });
  click('Tìm bản đích');
  for (const asset of ids) fireEvent.click(await screen.findByText('Thêm bản có sẵn · ' + asset));
  const offsets = screen.getAllByLabelText(/Độ lệch \(ms\)/);
  fireEvent.change(offsets[0], { target: { value: '-300' } });
  fireEvent.change(offsets[2], { target: { value: '+300' } });
  click('Xem trước từng bản');
  const send = await screen.findByRole('button', { name: 'Tạo nháp cho 2 bản đã xem trước' });
  expect(screen.getByText(/Kiểm tra độ lệch/)).toBeVisible();
  expect(saved.size).toBe(0);
  fireEvent.click(send);
  await screen.findByText(/Đã xử lý các dòng/);
  expect(screen.getAllByText(/Đã tạo nháp/)).toHaveLength(2);
  const posts = request.mock.calls.filter(([path]) => path.endsWith('/copy'));
  expect(posts.map(([, options]) => options.json.offsetMs)).toEqual([-300, 300]);
  expect([...saved]).toEqual([ids[0], ids[2]]);
  expect(request.mock.calls.some(([path]) => path.endsWith('/confirm'))).toBe(false);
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
