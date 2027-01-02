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

function begin(opening = false, ending = false, method = 'Có sẵn') {
  fireEvent.change(screen.getByLabelText('Căn cứ cho phép sử dụng phụ đề'), { target: { value: 'Giấy phép' } });
  fireEvent.click(screen.getByLabelText(method));
  fireEvent.change(screen.getByLabelText('Bản dựng và âm thanh'), { target: { value: 'Bản 1' } });
  const hard = screen.queryByLabelText('Bản này có thoại tiếng Việt đọc được ngay trên hình');
  if (hard) fireEvent.click(hard);
  const applies = screen.getAllByLabelText('Có cảnh cần kiểm tra');
  const omitted = screen.getAllByLabelText('Không áp dụng');
  fireEvent.click(opening ? applies[0] : omitted[0]);
  fireEvent.click(ending ? applies[1] : omitted[1]);
  for (const field of screen.queryAllByLabelText(/Lý do không áp dụng/)) {
    fireEvent.change(field, { target: { value: 'Không có đoạn này trong bản phim' } });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Tiếp theo · Kiểm tra mốc' }));
}

it('holds the inverse until both layers fit the new playlist and the editor is writable', () => {
  const props = {
    episode: {} as AdminEpisode,
    snapshot: { durationSeconds: 2, managed: [{}], tracks: [{ forced: true }, { forced: false }] } as Snapshot,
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
    snapshot={{ durationSeconds: 2, managed: [], hardCleanupRequired: false, activationGeneration: '0', tracks: [], videoAssetId: 'preview', hlsManifestUrl: '', status: 'PENDING',
      titleId: 'title', episodeId: 'episode', ordinal: 1, attempt: '1', setRevision: '0', reviewRevision: '0' }}
    timeline={{ dialogue: [], signs: [] }} editable save={vi.fn()} onInvalid={vi.fn()} />);
  const video = screen.getByTestId('preview');
  Object.defineProperties(video, {
    readyState: { value: 2 }, play: { value: async () => undefined }, pause: { value: vi.fn() }
  });
  fireEvent.click(screen.getByText('Exact'));
  begin();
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

function openReview([firstEnd, lastStart] = [9000, 10000], opening = false, signsOnly = false) {
  const save = vi.fn();
  render(<Review episode={{} as AdminEpisode} identity={{} as AuthenticationSnapshot}
    snapshot={{ durationSeconds: 30, managed: [{}], tracks: signsOnly ? [{ forced: true }] :
      [{ forced: false }, { forced: true }] } as Snapshot}
    timeline={{
      dialogue: signsOnly ? [] : [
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
  begin(opening);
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
  const { video, mark, fill } = openReview(undefined, true);
  fireEvent.click(screen.getByText('Dịch thời gian cho tất cả phụ đề rời'));
  fireEvent.click(screen.getByText('Câu đầu, câu cuối và các câu gần vị trí phát'));
  fill(/^Độ dịch/, '500');
  video.currentTime = 9.75;
  fireEvent.click(screen.getByRole('button', { name }));
  expect(video.currentTime).toBe(start - 1);
  for (const outside of [start - 1, start, end + 0.5]) {
    mark(outside);
    expect(screen.getByText('Dừng ở khung hình thuộc đoạn cần kiểm tra.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 4, name: /Đang kiểm tra/ })).toBeVisible();
    expect(screen.getAllByText(/^Đang kiểm tra/)).toHaveLength(1);
  }
  mark(start + 0.5);
  expect(screen.getByRole('status')).toHaveTextContent('Đã ghi nhận 1 mốc');
});

it('keeps the actual frame inside the approved cue and leaves free anchors independent', () => {
  const { video, mark, fill, save } = openReview();
  fireEvent.click(screen.getByText('Câu đầu, câu cuối và các câu gần vị trí phát'));
  fireEvent.click(screen.getByText('Câu cuối'));
  expect(video.currentTime).toBe(8.5);
  mark(8.5);
  expect(screen.getByRole('heading', { level: 4, name: 'Đang kiểm tra Câu cuối' })).toHaveFocus();
  mark(28.75);
  for (const [name, time] of [[/^Đầu ·/, 0.5], [/^Giữa ·/, 15], [/^Cuối ·/, 29.5], ['Chữ trên hình', 4]] as const) {
    fireEvent.click(screen.getByRole('button', { name }));
    mark(time);
  }
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  fill('Đồng bộ lời thoại, hình và âm thanh', 'ok');
  fill(/^Phạm vi kiểm tra/, 'QA');
  fireEvent.click(screen.getByLabelText(/^Đã đối chiếu đủ thoại/));
  fireEvent.click(screen.getByText('Xác nhận duyệt Vietsub'));
  expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ value: expect.objectContaining({
    decision: 'APPROVE', samples: expect.arrayContaining([
      { startMs: 28750, endMs: 29000, disposition: 'Câu cuối · 0 ms · OK' }
    ])
  }) }));
});

it('uses the exact millisecond for adjacent cue samples and a user boundary', () => {
  const { mark, video } = openReview([1001, 1001], true);
  fireEvent.click(screen.getByText('Câu đầu, câu cuối và các câu gần vị trí phát'));
  fireEvent.click(screen.getByText('Câu đầu'));
  mark(1.001);
  expect(screen.getByText('Dừng ở khung hình thuộc đoạn cần kiểm tra.')).toBeVisible();
  mark(1.001 - Number.EPSILON);
  fireEvent.click(screen.getByText('Xem lại các mốc đã ghi'));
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
  fireEvent.click(screen.getByText('Hủy kiểm tra mốc'));
  expect(screen.getByText('Sau mở đầu · 0:01.001')).toBeVisible();
});

function openHard(reviewing = true) {
  const save = vi.fn();
  const props = {
    episode: {} as AdminEpisode, identity: {} as AuthenticationSnapshot, save, editable: true,
    onInvalid: vi.fn(), snapshot: { durationSeconds: 2, managed: [], hardCleanupRequired: false, activationGeneration: '0', tracks: [] } as unknown as Snapshot,
    timeline: { dialogue: [], signs: [] }
  };
  const { rerender } = render(<Review {...props} reviewing={reviewing} />);
  const video = screen.getByTestId<HTMLVideoElement>('preview');
  Object.defineProperties(video, {
    readyState: { value: 2 }, play: { value: async () => undefined }, pause: { value: vi.fn() }
  });
  fireEvent.click(screen.getByText('Short'));
  const switchMode = (next: boolean) => rerender(<Review {...props} reviewing={next} />);
  return { video, save, switchMode };
}

function markSuggested(name: string | RegExp, delay = '0') {
  fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(screen.getByRole('button', { name: /^Dừng tại mốc gợi ý/ }));
  fireEvent.change(screen.getByLabelText('Độ lệch còn lại (ms)'), { target: { value: delay } });
  fireEvent.change(screen.getByLabelText('Kết quả đối chiếu'), { target: { value: 'Đã kiểm tra' } });
  fireEvent.click(screen.getByText('Xác nhận mốc hiện tại'));
}

function sampleThirds() {
  markSuggested(/^Đầu ·/);
  markSuggested(/^Giữa ·/);
  markSuggested(/^Cuối ·/);
}

it('keeps one video and an unfinished review when switching back from a read-only preview', () => {
  const { video, switchMode, save } = openHard(false);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  switchMode(true);
  expect(screen.getByText('Tiếp theo · Kiểm tra mốc')).toBeDisabled();
  expect(screen.getAllByRole('radio').every(input => !(input as HTMLInputElement).checked)).toBe(true);
  begin();
  fireEvent.click(screen.getByRole('button', { name: /^Đầu ·/ }));
  expect(screen.getByLabelText('Độ lệch còn lại (ms)')).toHaveValue(null);
  expect(screen.getByText('Xác nhận mốc hiện tại')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Kết quả đối chiếu'), { target: { value: 'Đang đối chiếu' } });
  switchMode(false);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Xác nhận mốc hiện tại' })).toBeNull();
  switchMode(true);
  expect(screen.getByTestId('preview')).toBe(video);
  expect(screen.getByLabelText('Kết quả đối chiếu')).toHaveValue('Đang đối chiếu');
  expect(save).not.toHaveBeenCalled();
});

it.each(['AI', 'Nhận giọng nói'])('requires explicit %s checks and all HARD evidence on a short clip', method => {
  const { save, switchMode } = openHard();
  begin(false, false, method);
  sampleThirds();
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  const approve = screen.getByRole('button', { name: 'Xác nhận duyệt Vietsub' });
  expect(approve).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Đồng bộ lời thoại, hình và âm thanh'), { target: { value: 'ok' } });
  fireEvent.change(screen.getByLabelText('Phạm vi kiểm tra'), { target: { value: 'Đoạn ngắn, không nhạc' } });
  const attestation = screen.getByLabelText(/^Đã kiểm tra phần dùng AI/);
  expect(attestation).not.toBeChecked();
  fireEvent.click(screen.getByLabelText(/^Đã kiểm tra chữ tiếng Việt/));
  expect(approve).toBeDisabled();
  fireEvent.click(attestation);
  expect(approve).toBeEnabled();
  fireEvent.click(screen.getByText('Bước trước'));
  switchMode(false);
  switchMode(true);
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  expect(approve).toBeEnabled();
  fireEvent.click(screen.getByText('Bước trước'));
  fireEvent.click(screen.getByText('Bước trước'));
  expect(screen.getByLabelText('Căn cứ cho phép sử dụng phụ đề')).toHaveValue('Giấy phép');
  fireEvent.click(screen.getByText('Tiếp theo · Kiểm tra mốc'));
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(approve);
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: 'decision', value: expect.objectContaining({
    mode: 'HARD', hardsubConfirmed: true, aiAttested: true,
    samples: [
      expect.objectContaining({ startMs: 60, endMs: 400 }),
      expect.objectContaining({ startMs: 600, endMs: 800 }),
      expect.objectContaining({ startMs: 1080, endMs: 1200 })
    ]
  }) });
});

it('rejects an inverted post-credit boundary, requires both samples and invalidates evidence on a cut change', () => {
  const { video, save } = openHard();
  begin(true, true);
  sampleThirds();
  const next = () => screen.getByText('Tiếp theo · Xác nhận');
  expect(next()).toBeDisabled();
  video.currentTime = 0.3;
  markSuggested('Đặt mốc · Sau mở đầu');
  video.currentTime = 0.2;
  fireEvent.click(screen.getByText('Đặt mốc · Sau kết phim'));
  expect(screen.getByRole('alert')).toHaveTextContent('Mốc mở đầu phải trước mốc kết phim');
  expect(next()).toBeDisabled();
  video.currentTime = 1;
  markSuggested('Đặt mốc · Sau kết phim');
  expect(next()).toBeEnabled();
  fireEvent.click(screen.getByText('Bước trước'));
  fireEvent.change(screen.getByLabelText('Bản dựng và âm thanh'), { target: { value: 'Bản khác' } });
  fireEvent.click(screen.getByText('Tiếp theo · Kiểm tra mốc'));
  expect(screen.getByRole('status')).toHaveTextContent('Đã ghi nhận 0 mốc');
  expect(screen.getByText('Tiếp theo · Xác nhận')).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

it('allows a checked time shift of a signs-only draft without permitting approval', () => {
  const { save, fill } = openReview(undefined, false, true);
  sampleThirds();
  markSuggested('Chữ trên hình');
  expect(screen.getByRole('alert')).toHaveTextContent('Cần ghép thêm tệp lời thoại trước khi duyệt');
  expect(screen.getByText('Tiếp theo · Xác nhận')).toBeDisabled();
  fireEvent.click(screen.getByText('Dịch thời gian cho tất cả phụ đề rời'));
  fill(/^Độ dịch/, '500');
  expect(screen.getByText('Tiếp theo · Xác nhận')).toBeDisabled();
  sampleThirds();
  markSuggested('Chữ trên hình');
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  expect(screen.queryByRole('button', { name: 'Xác nhận duyệt Vietsub' })).toBeNull();
  fill('Đồng bộ lời thoại, hình và âm thanh', 'ok');
  fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi thời gian · 500 ms' }));
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: 'offset', delta: 500 });
});

it('records measured delay separately and does not allow an offset write until every warning is checked', () => {
  const { video, save, fill } = openReview([3000, 10000]);
  fireEvent.click(screen.getByText('Dịch thời gian cho tất cả phụ đề rời'));
  fill(/^Độ dịch/, '500');
  sampleThirds();
  markSuggested('Chữ trên hình');
  expect(screen.getByText('Tiếp theo · Xác nhận')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /khoảng trống/ }));
  fireEvent.click(screen.getByText('Đo bằng hai khung hình'));
  video.currentTime = 5.1;
  fireEvent.click(screen.getByText('Lấy lúc nghe hoặc thấy'));
  video.currentTime = 5.2;
  fireEvent.click(screen.getByText('Lấy lúc hiện chữ'));
  fireEvent.click(screen.getByText('Dùng độ lệch đã đo · 100 ms'));
  expect(screen.getByLabelText('Độ lệch còn lại (ms)')).toHaveValue(100);
  fill('Kết quả đối chiếu', 'Đã xử lý');
  fireEvent.click(screen.getByText('Xác nhận mốc hiện tại'));
  fireEvent.click(screen.getByText('Tiếp theo · Xác nhận'));
  fill('Đồng bộ lời thoại, hình và âm thanh', 'ok');
  const apply = screen.getByRole('button', { name: 'Lưu thay đổi thời gian · 500 ms' });
  expect(apply).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Xác nhận duyệt Vietsub' })).toBeNull();
  fill(/^Vì sao có thể chấp nhận/, 'Đã đối chiếu lại');
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(apply);
  expect(save).toHaveBeenCalledExactlyOnceWith({ kind: 'offset', delta: 500 });
});
