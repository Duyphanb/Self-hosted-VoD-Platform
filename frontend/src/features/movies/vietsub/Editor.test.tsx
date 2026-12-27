import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import { Editor } from './Editor';
import { readSnapshot, writeChange } from './adminApi';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../auth/AuthContext', () => {
  const client = { request, getAuthenticationSnapshot: () => ({ generation: 1, userId: 'admin' }) };
  return { useApiClient: () => client, useAuth: vi.fn() };
});

vi.mock('./Review', () => ({
  Review: ({ onInvalid }: { onInvalid: () => void }) => <button onClick={() => onInvalid()}>Media failed</button>
}));

beforeEach(() => {
  vi.clearAllMocks();
});
vi.mock('./adminApi', async importOriginal => ({
  ...await importOriginal<typeof import('./adminApi')>(),
  readSnapshot: vi.fn(async () => ({ tracks: [{ id: 'track', label: 'Tiếng Việt' }], status: 'PENDING' })),
  readTimeline: async () => ({ dialogue: [], signs: [] }),
  writeChange: vi.fn()
}));

it.each([
  [400, 'file.cue.23', 'Câu 23 không hợp lệ'],
  [409, 'internal detail', 'Dữ liệu đã thay đổi']
] as const)('shows the request ID and safe detail after a %i write failure', async (status, message, detail) => {
  vi.mocked(writeChange).mockRejectedValueOnce(new ApiRequestError(status, {
    timestamp: '2026-12-27', code: 'INVALID_SUBTITLE', status, message, requestId: 'qa-id-123'
  }));
  const report = vi.fn();
  render(<Editor episode={{} as AdminEpisode} report={report} refresh={vi.fn(async () => undefined)}
    busy={false} setBusy={vi.fn()} editable />);
  fireEvent.click(await screen.findByText('Xác nhận xóa Tiếng Việt'));
  const notice = await screen.findByText(/Mã yêu cầu: qa-id-123/);
  expect(notice).toHaveTextContent(detail);
  expect(notice).not.toHaveTextContent(message);
  expect(report.mock.lastCall?.[1]).toBe(notice.textContent);
});

it.each([401, 403, 404, 503])('only allows a separate decision check after non-auth preview failure %i', async status => {
  vi.mocked(readSnapshot).mockRejectedValueOnce(new ApiRequestError(status, null));
  render(<Editor episode={{} as AdminEpisode} report={vi.fn()} refresh={vi.fn(async () => undefined)}
    busy={false} setBusy={vi.fn()} editable={false} />);
  await screen.findByText('Đọc lại và mở xem trước');
  const check = screen.queryByRole('button', { name: 'Kiểm tra bản duyệt để thu hồi' });
  expect(!!check).toBe(status === 404 || status === 503);
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ['current', '1'], ['changed', '1'], ['denied', '1'],
  ['current', 'READY:1'], ['attempt changed', 'READY:1']
] as const)(
  'rechecks an approval without reloading failed media when the decision is %s (attempt %s)', async (state, attempt) => {
    const episode = { id: 'ep', titleId: 'movie', ordinal: 1,
      currentReadyAssetId: '5f1e2d3c-4b5a-4968-8776-655443322110' } as AdminEpisode;
    const approval = { titleId: 'movie', episodeId: 'ep', ordinal: 1, videoAssetId: episode.currentReadyAssetId,
      attempt, setRevision: '0', reviewRevision: '3', status: 'APPROVED' };
    request.mockReset().mockResolvedValueOnce(approval);
    if (state === 'denied') request.mockRejectedValueOnce(new ApiRequestError(403, null));
    else if (state === 'attempt changed') request.mockResolvedValueOnce({ ...approval, attempt: '1' });
    else request.mockResolvedValueOnce(state === 'current' ? approval : { ...approval, reviewRevision: '4' });
    if (state === 'current') {
      request.mockResolvedValueOnce({ ...approval, status: 'REVOKED', reviewRevision: '4' });
    }
    render(<Editor episode={episode} report={vi.fn()} refresh={vi.fn(async () => undefined)}
      busy={false} setBusy={vi.fn()} editable={false} />);
    fireEvent.click(await screen.findByText('Media failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra bản duyệt để thu hồi' }));
    fireEvent.change(await screen.findByLabelText('Lý do thu hồi'), { target: { value: '  Kiểm tra quyền  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thu hồi và ngừng phát hành' }));
    if (state === 'current') {
      await screen.findByText('Đã thu hồi Vietsub.');
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls[2][1]).toMatchObject({
        method: 'PUT', json: { attempt, decision: 'REVOKE', reason: 'Kiểm tra quyền', reviewRevision: '3' }
      });
    } else {
      await screen.findByText('Dữ liệu đã thay đổi hoặc chưa đủ điều kiện. Mở lại và xác nhận bản mới.');
      expect(request).toHaveBeenCalledTimes(2);
    }
    expect(request.mock.calls.every(([path]) =>
      path === '/admin/video-assets/' + episode.currentReadyAssetId + '/vietsub-review')).toBe(true);
    expect(screen.queryByText('Media failed')).toBeNull();
    expect(screen.queryByLabelText('Lý do thu hồi')).toBeNull();
  }
);
