import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MarkerFields } from './MarkerFields';

it('takes the observed frame and keeps a partial range invalid until both ends are set', () => {
  const change = vi.fn();
  const seek = vi.fn();
  render(<MarkerFields initial={{ chapters: [] }} limit={6000} frame={1234} onChange={change} seek={seek} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lấy mốc đang xem cho Bắt đầu mở đầu' }));
  expect(screen.getByLabelText('Bắt đầu mở đầu')).toHaveValue('00:01.234');
  expect(change).toHaveBeenLastCalledWith(undefined);
  fireEvent.change(screen.getByLabelText('Kết thúc mở đầu'), { target: { value: '00:05.200' } });
  expect(change).toHaveBeenLastCalledWith({ chapters: [], opening: { startMs: 1234, endMs: 5200 } });
  expect(seek).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Tua đến Kết thúc mở đầu' }));
  expect(seek).toHaveBeenCalledWith(5200);
});

it('requires a valid chapter label, permits explicit empty and never invents frame precision', () => {
  const change = vi.fn();
  render(<MarkerFields initial={{ chapters: [] }} limit={6000} frame={null} onChange={change} seek={vi.fn()} />);
  expect(screen.getByRole('button', { name: 'Lấy mốc đang xem cho Kết thúc kết phim' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Thêm chương' }));
  fireEvent.change(screen.getByLabelText('Mốc chương 1'), { target: { value: '00:00' } });
  expect(change).toHaveBeenLastCalledWith(undefined);
  fireEvent.change(screen.getByLabelText('Tên chương 1'), { target: { value: 'Sau cơn mưa' } });
  expect(change).toHaveBeenLastCalledWith({ chapters: [{ timeMs: 0, label: 'Sau cơn mưa' }] });
  fireEvent.click(screen.getByRole('button', { name: 'Tạo nháp rỗng' }));
  expect(change).toHaveBeenLastCalledWith({ chapters: [] });
});

it('keeps local changes on a malformed import and waits for consent on a valid import', async () => {
  const change = vi.fn();
  const initial = { chapters: [{ timeMs: 0, label: 'Giữ lại' }] };
  render(<MarkerFields initial={initial} limit={6000} frame={null} onChange={change} seek={vi.fn()} />);
  const input = screen.getByLabelText(/Tệp UTF-8/);
  const load = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const file = { size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.buffer) };
    fireEvent.change(input, { target: { files: [file] } });
  };
  load('{"chapters":[],"chapters":[]}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Tệp không hợp lệ');
  expect(screen.getByLabelText('Tên chương 1')).toHaveValue('Giữ lại');
  load('{"chapters":[]}');
  const replace = await screen.findByText(/Thay nội dung đang sửa/);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(replace);
  expect(change).toHaveBeenCalledWith({ chapters: [] });
});
