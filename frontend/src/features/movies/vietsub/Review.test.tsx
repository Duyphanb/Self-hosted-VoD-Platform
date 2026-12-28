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
    <button onClick={() => onDuration(30000)}>Long</button>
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

function openReview([firstEnd, lastStart] = [9000, 10000]) {
  const save = vi.fn();
  render(<Review episode={{} as AdminEpisode} identity={{} as AuthenticationSnapshot}
    snapshot={{ durationSeconds: 30, tracks: [{ forced: false }, { forced: true }] } as Snapshot}
    timeline={{
      dialogue: [
        { startMs: 1000, endMs: firstEnd, lines: [['Một']] },
        { startMs: lastStart, endMs: 29000, lines: [['Hai']] }
      ],
      signs: [
        { startMs: 3000, endMs: 7000, lines: [['Biển']] },
        { startMs: 8000, endMs: 11000, lines: [['Nhà']] }
      ]
    }} editable save={save} onInvalid={vi.fn()} />);
  const video = screen.getByTestId<HTMLVideoElement>('preview');
  Object.defineProperties(video, {
    readyState: { value: 2 }, play: { value: async () => undefined }, pause: { value: vi.fn() }
  });
  fireEvent.click(screen.getByText('Long'));
  const fill = (name: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const mark = (time: number) => {
    video.currentTime = time;
    fill('Độ lệch còn lại (ms)', '0');
    fill('Kết quả đối chiếu', 'OK');
    fireEvent.click(screen.getByText('Xác nhận mốc hiện tại'));
  };
  return { video, mark, fill, save };
}

it.each([
  ['Câu đầu', 1, 9], ['Câu cuối', 10, 29], [/Một$/, 1, 9], [/Hai$/, 10, 29],
  [/Biển$/, 3, 7], [/Nhà$/, 8, 11], ['Đặt mốc · Sau mở đầu', 10, 29]
] as const)('only accepts a frame within the shifted selection for %s', (name, start, end) => {
  const { video, mark, fill } = openReview();
  fill(/^Độ dịch/, '500');
  video.currentTime = 9.75;
  fireEvent.click(screen.getByRole('button', { name }));
  expect(video.currentTime).toBe(start - 1);
  for (const outside of [start - 1, start, end + 0.5]) {
    mark(outside);
    expect(screen.getByText('Dừng ở khung hình thuộc đoạn cần kiểm tra.')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Đang kiểm tra');
  }
  mark(start + 0.5);
  expect(screen.getByRole('status')).toHaveTextContent('Đã ghi nhận 1 mốc');
});

it('keeps the actual frame inside the approved cue and leaves free anchors independent', () => {
  const { video, mark, fill, save } = openReview();
  fill('Bản dựng và âm thanh', 'Bản 1');
  fireEvent.click(screen.getByText('Câu cuối'));
  expect(video.currentTime).toBe(8.5);
  mark(8.5);
  expect(screen.getByRole('status')).toHaveTextContent('Đang kiểm tra Câu cuối');
  mark(28.75);
  for (const [name, time] of [[/^Đầu ·/, 0.5], [/^Giữa ·/, 15], [/^Cuối ·/, 29.5], ['Chữ trên hình', 4]] as const) {
    fireEvent.click(screen.getByRole('button', { name }));
    mark(time);
  }
  fill('Đồng bộ lời thoại, hình và âm thanh', 'ok');
  fill('Tham chiếu quyền sử dụng', 'QA');
  fill(/^Phạm vi kiểm tra/, 'QA');
  fireEvent.click(screen.getByLabelText('Có sẵn'));
  fireEvent.click(screen.getByLabelText(/^Đã đối chiếu đủ thoại/));
  fireEvent.click(screen.getByText('Xác nhận duyệt Vietsub'));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ value: expect.objectContaining({
    decision: 'APPROVE', samples: expect.arrayContaining([
      { startMs: 28750, endMs: 29000, disposition: 'Câu cuối · 0 ms · OK' }
    ])
  }) }));
});

it('uses the exact millisecond for adjacent cue samples and a user boundary', () => {
  const { mark, video } = openReview([1001, 1001]);
  fireEvent.click(screen.getByText('Câu đầu'));
  mark(1.001);
  expect(screen.getByText('Dừng ở khung hình thuộc đoạn cần kiểm tra.')).toBeVisible();
  mark(1.001 - Number.EPSILON);
  expect(screen.getByText(/0:01.000 · Câu đầu/)).toBeVisible();
  fireEvent.click(screen.getByText('Câu cuối'));
  mark(1.001);
  const replay = screen.getByText(/0:01.001 · Câu cuối/);
  expect(replay).toBeVisible();
  video.currentTime = 5;
  fireEvent.click(replay);
  expect(video.currentTime).toBeGreaterThanOrEqual(1.001);
  expect(video.currentTime).toBeLessThan(1.002);
  video.currentTime = 1.001;
  fireEvent.click(screen.getByText('Đặt mốc · Sau mở đầu'));
  expect(screen.getByText('Sau mở đầu · 0:01.001')).toBeVisible();
});
