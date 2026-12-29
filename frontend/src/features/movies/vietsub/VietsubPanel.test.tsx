import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useSearchParams } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { AdminEpisode } from '../catalogAdminApi';
import VietsubPanel from './VietsubPanel';

vi.mock('./Editor', () => ({
  Editor: ({ episode, reviewing, onDirty }: {
    episode: AdminEpisode; reviewing: boolean; onDirty: (value: boolean) => void;
  }) => <>
    <p data-testid="preview">{episode.currentReadyAssetId} · {episode.ordinal}</p>
    {reviewing && <button onClick={() => onDirty(true)}>Bắt đầu ghi</button>}
  </>
}));

describe('a preview belongs to the confirmed episode mapping', () => {
  it('moves focus from the loading region to the heading without taking it from another control', () => {
    const props = { title: 'Mùa 2', close: vi.fn(), refresh: vi.fn(), episodes: [] };
    const view = (ready: boolean) => <main tabIndex={-1}>
      <button type="button">Khác</button>
      {ready && <VietsubPanel {...props} />}
    </main>;
    const { rerender } = render(view(false));
    screen.getByRole('main').focus();
    rerender(view(true));
    expect(screen.getByRole('heading', { name: 'Vietsub · Mùa 2' })).toHaveFocus();

    rerender(view(false));
    const other = screen.getByRole('button', { name: 'Khác' });
    other.focus();
    rerender(view(true));
    expect(other).toHaveFocus();
  });

  it.each([{ ordinal: 4 }, { currentReadyAssetId: 'replacement' }])(
    'stops and waits for an explicit reopen after a catalog refetch with %o', change => {
      const episode = { id: 'episode', ordinal: 3, currentReadyAssetId: 'first' } as AdminEpisode;
      const next = { ...episode, ...change };
      const props = { title: 'Mùa 2', initial: episode, close: vi.fn(), refresh: vi.fn() };
      const { rerender } = render(<VietsubPanel {...props} episodes={[episode]} />);
      expect(screen.getByTestId('preview')).toHaveTextContent('first · 3');

      rerender(<VietsubPanel {...props} episodes={[next]} />);
      expect(screen.queryByTestId('preview')).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('Dữ liệu đã thay đổi');
      fireEvent.click(screen.getByRole('button', { name: 'Đọc lại và mở xem trước' }));
      expect(screen.getByTestId('preview')).toHaveTextContent(`${next.currentReadyAssetId} · ${next.ordinal}`);
    }
  );
});

it('allows switching mode but guards against discarding work when leaving the episode or reloading', async () => {
  const episode = { id: 'first', ordinal: 1, currentReadyAssetId: 'ready', displayLabel: 'SP1' } as AdminEpisode;
  function Episodes() {
    const [params, navigate] = useSearchParams();
    const mode = params.get('mode') === 'review' ? 'review' : 'preview';
    const id = params.get('episode');
    if (id !== 'first') return <p>Đã rời tập</p>;
    return <>
      <VietsubPanel title="Chuyến tàu" titleCode="draft-b" releaseYear={2024} mode={mode} episodes={[episode]}
        initial={episode} onModeChange={next => navigate({ episode: id, mode: next }, { replace: true })}
        refresh={vi.fn()} close={() => navigate({})} />
      <button onClick={() => navigate({ episode: 'other' })}>Tập khác</button>
    </>;
  }
  const router = createMemoryRouter([{ path: '/', element: <Episodes /> }], {
    initialEntries: ['/', '/?episode=first&mode=preview']
  });
  render(<RouterProvider router={router} />);
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Chuyến tàu');
  expect(screen.getByText('2024 · Mã phim · draft-b')).toBeVisible();
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Tập 1 · SP1 · Chưa đặt tên');
  expect(screen.queryByText('Bắt đầu ghi')).toBeNull();
  fireEvent.click(screen.getByText('Duyệt phụ đề'));
  fireEvent.click(await screen.findByText('Bắt đầu ghi'));
  fireEvent.click(screen.getByText('Xem thử'));
  expect(screen.queryByRole('dialog')).toBeNull();
  const reload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(reload);
  expect(reload.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByText('Tập khác'));
  expect(await screen.findByRole('dialog')).toBeVisible();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByTestId('preview')).toBeVisible();
  fireEvent.click(screen.getByText('Quay lại danh sách tập'));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Bỏ phần đang làm?');
  await act(() => router.navigate(-1));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(screen.getByRole('dialog').closest('[inert]')).toBeNull();
  expect(screen.getByRole('button', { name: 'Tiếp tục chỉnh sửa' })).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('preview')).toBeVisible();
  fireEvent.click(screen.getByText('Quay lại danh sách tập'));
  fireEvent.click(screen.getByText('Bỏ thay đổi'));
  expect(await screen.findByText('Đã rời tập')).toBeVisible();
});
