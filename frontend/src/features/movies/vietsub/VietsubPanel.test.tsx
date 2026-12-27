import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AdminEpisode } from '../catalogAdminApi';
import VietsubPanel from './VietsubPanel';

vi.mock('./Editor', () => ({
  Editor: ({ episode }: { episode: AdminEpisode }) =>
    <p data-testid="preview">{episode.currentReadyAssetId} · {episode.ordinal}</p>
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
