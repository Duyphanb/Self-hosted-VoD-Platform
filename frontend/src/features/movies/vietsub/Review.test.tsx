import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import type { AuthenticationSnapshot } from '../../../lib/api/client';
import type { AdminEpisode } from '../catalogAdminApi';
import type { Snapshot } from './adminApi';
import { Review } from './Review';

vi.mock('./Preview', () => ({
  Preview: ({ onDuration, media }: { onDuration: (ms: number) => void; media: RefObject<HTMLVideoElement> }) => <>
    <video data-testid="preview" ref={media} />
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


it.each(['confirm', 'cancel'])('restores the sample shortcut after %s', action => {
  render(<Review episode={{} as AdminEpisode} identity={{} as AuthenticationSnapshot}
    snapshot={{ durationSeconds: 2, tracks: [], videoAssetId: 'preview', hlsManifestUrl: '', status: 'PENDING',
      titleId: 'title', episodeId: 'episode', ordinal: 1, attempt: '1', setRevision: '0', reviewRevision: '0' }}
    timeline={{ dialogue: [], signs: [] }} editable save={vi.fn()} onInvalid={vi.fn()} />);
  const video = screen.getByTestId('preview');
  Object.defineProperties(video, {
    readyState: { value: 2 }, play: { value: async () => undefined }, pause: { value: vi.fn() }
  });
  fireEvent.click(screen.getByText('Exact'));
  const shortcut = screen.getByRole('button', { name: /^Đầu ·/ });
  shortcut.focus();
  fireEvent.click(shortcut);
  if (action === 'confirm') {
    fireEvent.change(screen.getByLabelText('Độ lệch còn lại (ms)'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Kết quả đối chiếu'), { target: { value: 'OK' } });
  }
  const name = action === 'confirm' ? 'Xác nhận mốc hiện tại' : 'Hủy kiểm tra mốc';
  const finish = screen.getByRole('button', { name });
  finish.focus();
  fireEvent.click(finish);
  const count = action === 'confirm' ? 1 : 0;
  expect(screen.getByRole('status')).toHaveTextContent(`Đã ghi nhận ${count} mốc`);
  expect(shortcut).toHaveFocus();
});
