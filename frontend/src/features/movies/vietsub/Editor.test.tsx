import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import { Editor } from './Editor';
import { writeChange } from './adminApi';

vi.mock('../../auth/AuthContext', () => {
  const client = { getAuthenticationSnapshot: () => ({ generation: 1, userId: 'admin' }) };
  return { useApiClient: () => client, useAuth: vi.fn() };
});

vi.mock('./Review', () => ({ Review: () => null }));
vi.mock('./adminApi', async importOriginal => ({
  ...await importOriginal<typeof import('./adminApi')>(),
  readSnapshot: async () => ({ tracks: [{ id: 'track', label: 'Tiếng Việt' }], status: 'PENDING' }),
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
