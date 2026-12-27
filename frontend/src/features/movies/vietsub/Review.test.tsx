import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import type { Snapshot } from './adminApi';
import { Review } from './Review';

vi.mock('./Preview', () => ({
  Preview: ({ onDuration }: { onDuration: (ms: number) => void }) => <>
    <button onClick={() => onDuration(1200)}>Short</button>
    <button onClick={() => onDuration(1500)}>Exact</button>
  </>
}));

it('holds the inverse until both layers fit the new playlist and the editor is writable', () => {
  const props = {
    episode: {} as AdminEpisode,
    snapshot: { durationSeconds: 2, tracks: [{ forced: true }, { forced: false }] } as Snapshot,
    identity: {} as AuthenticationSnapshot,
    timeline: {
      dialogue: [{ startMs: 100, endMs: 800, lines: [['Chào']] }],
      signs: [{ startMs: 200, endMs: 1300, lines: [['Lối ra']] }]
    },
    save: vi.fn(), onInvalid: vi.fn(), undo: 200
  };
  const { rerender } = render(<Review {...props} editable />);
  const undo = screen.getByRole('button', { name: 'Hoàn tác 200 ms' });
  expect(undo).toBeDisabled();
  fireEvent.click(screen.getByText('Short'));
  expect(undo).toBeDisabled();
  fireEvent.click(screen.getByText('Exact'));
  expect(undo).toBeEnabled();
  fireEvent.click(undo);
  expect(props.save).toHaveBeenCalledWith({ kind: 'offset', delta: 200 }, true);
  rerender(<Review {...props} editable={false} />);
  expect(screen.queryByRole('button', { name: 'Hoàn tác 200 ms' })).toBeNull();
});
