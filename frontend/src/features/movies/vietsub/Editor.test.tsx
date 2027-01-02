import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import { Editor } from './Editor';
import { readSnapshot, readTimeline, StaleMapping, writeChange, type Snapshot } from './adminApi';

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
  readSnapshot: vi.fn(async () => ({ managed: [{ id: 'track', label: 'Tiếng Việt' }], tracks: [{ id: 'track', label: 'Tiếng Việt' }], status: 'PENDING' })),
  readTimeline: vi.fn(async () => ({ dialogue: [], signs: [] })),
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
    const approval = { titleId: 'movie', episodeId: 'ep', activationGeneration: '0', ordinal: 1, videoAssetId: episode.currentReadyAssetId,
      attempt, setRevision: '0', reviewRevision: '3', status: 'APPROVED' };
    request.mockReset().mockResolvedValueOnce(approval);
    if (state === 'denied') request.mockRejectedValueOnce(new ApiRequestError(403, null));
    else if (state === 'attempt changed') request.mockResolvedValueOnce({ ...approval, attempt: '1' });
    else request.mockResolvedValueOnce(state === 'current' ? approval : { ...approval, reviewRevision: '4' });
    if (state === 'current') {
      const result = { ...approval, status: 'REVOKED', reviewRevision: '4' };
      request.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
    }
    render(<Editor episode={episode} report={vi.fn()} refresh={vi.fn(async () => undefined)}
      busy={false} setBusy={vi.fn()} editable={false} />);
    fireEvent.click(await screen.findByText('Media failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra bản duyệt để thu hồi' }));
    fireEvent.change(await screen.findByLabelText('Lý do thu hồi'), { target: { value: '  Kiểm tra quyền  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thu hồi và ngừng phát hành' }));
    if (state === 'current') {
      await screen.findByText('Đã thu hồi Vietsub.');
      expect(request).toHaveBeenCalledTimes(4);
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

it.each(['current', 'changed', 'denied', 'readback changed'] as const)(
  'withdraws from an open preview using only the decision endpoint when %s', async state => {
    const episode = { id: 'ep', titleId: 'movie', ordinal: 1,
      currentReadyAssetId: '5f1e2d3c-4b5a-4968-8776-655443322110' } as AdminEpisode;
    const snapshot: Snapshot = { titleId: 'movie', episodeId: 'ep', activationGeneration: '0', ordinal: 1,
      videoAssetId: episode.currentReadyAssetId!, attempt: '1', setRevision: '0', reviewRevision: '3',
      status: 'APPROVED', tracks: [], managed: [], hardCleanupRequired: false, durationSeconds: 30, hlsManifestUrl: '/preview/master.m3u8' };
    const revoked = { ...snapshot, status: 'REVOKED', reviewRevision: '4' };
    vi.mocked(readSnapshot).mockResolvedValueOnce(snapshot);
    request.mockReset();
    if (state === 'denied') request.mockRejectedValueOnce(new ApiRequestError(403, null));
    else if (state === 'changed') request.mockResolvedValueOnce({ ...snapshot, attempt: '2' });
    else request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(revoked)
      .mockResolvedValueOnce(state === 'current' ? revoked : { ...revoked, reviewRevision: '5' });
    render(<Editor episode={episode} report={vi.fn()} refresh={vi.fn(async () => undefined)}
      busy={false} setBusy={vi.fn()} editable={false} />);
    fireEvent.click(await screen.findByText('Tệp phụ đề và thu hồi'));
    fireEvent.change(screen.getByLabelText('Lý do thu hồi'), { target: { value: '  Bản cũ  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận thu hồi và ngừng phát hành' }));
    if (state === 'current') await screen.findByText('Đã thu hồi Vietsub.');
    else await screen.findByText('Dữ liệu đã thay đổi hoặc chưa đủ điều kiện. Mở lại và xác nhận bản mới.');
    expect(readSnapshot).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Media failed')).toBeNull();
    expect(screen.queryByLabelText('Lý do thu hồi')).toBeNull();
    expect(writeChange).not.toHaveBeenCalled();
    const written = state === 'current' || state === 'readback changed';
    expect(request.mock.calls.map(([, options]) => options.method ?? 'GET'))
      .toEqual(written ? ['GET', 'PUT', 'GET'] : ['GET']);
    expect(request.mock.calls.every(([path]) =>
      path === '/admin/video-assets/' + episode.currentReadyAssetId + '/vietsub-review')).toBe(true);
    if (written) expect(request.mock.calls[1][1].json).toMatchObject({
      decision: 'REVOKE', reason: 'Bản cũ', attempt: '1', reviewRevision: '3'
    });
  }
);

it.each(['preflight', 'write', 'readback', 'recovery'] as const)(
  'retires the preview and QC row when access is denied during %s', async phase => {
    const denied = new ApiRequestError(403, {
      timestamp: '2026-12-28', code: 'FORBIDDEN', status: 403, message: 'internal detail', requestId: 'qa-denied'
    });
    const report = vi.fn();
    render(<Editor episode={{} as AdminEpisode} report={report} refresh={vi.fn(async () => undefined)}
      busy={false} setBusy={vi.fn()} editable />);
    const remove = await screen.findByText('Xác nhận xóa Tiếng Việt');
    const snapshot = report.mock.lastCall![0] as Snapshot;
    if (phase === 'write') vi.mocked(writeChange).mockRejectedValueOnce(denied);
    else {
      if (phase !== 'preflight') {
        vi.mocked(readSnapshot).mockResolvedValueOnce(snapshot);
        if (phase === 'recovery') vi.mocked(writeChange).mockRejectedValueOnce(new TypeError('Network failure'));
        else vi.mocked(writeChange).mockResolvedValueOnce(undefined);
      }
      vi.mocked(readSnapshot).mockRejectedValueOnce(denied);
    }
    fireEvent.click(remove);
    const notice = await screen.findByText(/Mã yêu cầu: qa-denied/);
    expect(notice).toHaveTextContent('Bản xem trước đã dừng');
    expect(notice).not.toHaveTextContent('internal detail');
    expect(screen.queryByText('Media failed')).toBeNull();
    expect(screen.queryByText('Xác nhận xóa Tiếng Việt')).toBeNull();
    expect(screen.queryByText('Kiểm tra bản duyệt để thu hồi')).toBeNull();
    expect(screen.getByText('Đọc lại và mở xem trước')).toBeEnabled();
    expect(report.mock.lastCall).toEqual([undefined, notice.textContent]);
    expect(writeChange).toHaveBeenCalledTimes(phase === 'preflight' ? 0 : 1);
  }
);

it('keeps the draft after a temporary preflight outage and waits for a new confirmation', async () => {
  const report = vi.fn();
  render(<Editor episode={{} as AdminEpisode} report={report} refresh={vi.fn(async () => undefined)}
    busy={false} setBusy={vi.fn()} editable />);
  const remove = await screen.findByText('Xác nhận xóa Tiếng Việt');
  vi.mocked(readSnapshot).mockRejectedValueOnce(new ApiRequestError(503, null));
  fireEvent.click(remove);
  await screen.findByText(/Chưa xác nhận được kết quả/);
  expect(writeChange).not.toHaveBeenCalled();
  expect(screen.getByText('Media failed')).toBeVisible();
  expect(report.mock.lastCall?.[0]).toBeDefined();
  expect(remove).toBeEnabled();
});

it.each([new ApiRequestError(404, null), new ApiRequestError(409, null), new StaleMapping()])(
  'discards the snapshot if the track binding is stale at open (%s)', async error => {
    vi.mocked(readTimeline).mockRejectedValueOnce(error);
    const report = vi.fn();
    render(<Editor episode={{} as AdminEpisode} report={report} refresh={vi.fn(async () => undefined)}
      busy={false} setBusy={vi.fn()} editable />);
    await screen.findByText(/Dữ liệu đã thay đổi/);
    expect(report.mock.lastCall?.[0]).toBeUndefined();
    expect(screen.queryByText('Xác nhận xóa Tiếng Việt')).toBeNull();
    expect(screen.getByText('Kiểm tra bản duyệt để thu hồi')).toBeEnabled();
  }
);

it('does not report a successful readback if the remaining track already belongs to a newer set', async () => {
  const report = vi.fn();
  const first = { attempt: '1', setRevision: '1', reviewRevision: '1', status: 'PENDING',
    managed: [{ id: 'speech', label: 'Tiếng Việt' }, { id: 'signs', forced: true, label: 'Biển' }],
    tracks: [{ id: 'speech', label: 'Tiếng Việt' }, { id: 'signs', forced: true, label: 'Biển' }] } as Snapshot;
  vi.mocked(readSnapshot).mockResolvedValueOnce(first).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...first, setRevision: '2', reviewRevision: '2', managed: first.managed.slice(1), tracks: first.tracks.slice(1) });
  render(<Editor episode={{} as AdminEpisode} report={report} refresh={vi.fn(async () => undefined)}
    busy={false} setBusy={vi.fn()} editable />);
  const remove = await screen.findByText('Xác nhận xóa Tiếng Việt');
  vi.mocked(readTimeline).mockRejectedValueOnce(new ApiRequestError(404, null));
  fireEvent.click(remove);
  await screen.findByText(/Dữ liệu đã thay đổi/);
  expect(screen.queryByText(/Đã đọc lại bộ/)).toBeNull();
  expect(report.mock.lastCall?.[0]).toBeUndefined();
  expect(screen.getByText('Đọc lại và mở xem trước')).toBeEnabled();
  expect(screen.getByText('Kiểm tra bản duyệt để thu hồi')).toBeEnabled();
  expect(writeChange).toHaveBeenCalledOnce();
});
