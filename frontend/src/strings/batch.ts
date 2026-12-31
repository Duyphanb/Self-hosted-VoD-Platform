export const batchText = {
  files: 'Chọn tệp cho một phần phim', choose: 'Chọn tệp video', target: 'Ghép vào tập',
  guide: 'Mỗi lô chỉ thuộc một tựa và một phần. Chỉ gợi ý theo nhãn tập đã có. Hãy chọn thủ công cho tập đặc biệt.',
  part: 'Theo nhãn trong phần', whole: 'Theo mùa đã xác minh', manual: 'Tự ghép', season: 'Mùa',
  first: 'Số trong mùa ứng với nhãn 1', basis: 'Cách đánh số tệp', proposed: 'Gợi ý theo nhãn',
  unmapped: 'Chưa ghép', exclude: 'Bỏ qua', include: 'Ghép lại', selected: 'Chọn gửi', excluded: 'Đã bỏ qua',
  duplicate: 'Có nhiều tệp cùng đích. Hãy bỏ qua hoặc ghép lại từng tệp.',
  mismatch: 'Chưa xác định được tập. Kiểm tra mùa, phần và nhãn trước khi chọn thủ công.',
  noTarget: 'Tập không còn trong phần đã chọn.', busy: 'Tập đang nhận hoặc mã hóa video.',
  ready: 'Đủ điều kiện', review: 'Kiểm tra trước khi gửi', selectAll: 'Chọn tất cả tệp hợp lệ',
  count: (n: number, total: number, invalid: number) =>
    `Đã chọn ${n}/${total} tệp · ${invalid} ngoại lệ · ${total - n} tệp sẽ không gửi`,
  missing: (labels: string) => `Các tập chưa ghép sẽ được giữ nguyên · ${labels}`,
  submit: (n: number) => `Tải ${n} tệp`, stop: 'Dừng lô', stopping: 'Đang đợi tệp hiện tại kết thúc',
  help: 'Dừng lô chỉ ngăn gửi tệp tiếp theo. Tệp đang gửi và việc đã nhận vẫn tiếp tục.',
  transient: 'Bạn có thể chuyển trang trong ứng dụng. Khi tải lại hoặc đóng thẻ, hãy đối soát lịch sử rồi chọn lại tệp.',
  back: 'Sửa ghép cặp', tray: 'Xem lô tải lên', finish: 'Đóng lô', discard: 'Bỏ danh sách tệp này?',
  different: 'Đang có một lô khác trong thẻ này. Hãy quay lại lô đó trước khi bắt đầu lô mới.',
  paused: 'Đã dừng lô. Kiểm tra từng kết quả trước khi chọn lại các tệp chưa gửi.',
  finished: 'Đã xử lý danh sách gửi', retry: 'Xem lại tệp chưa gửi', results: 'Kết quả tải lên',
  receipt: 'Đã nhận và đang chờ mã hóa', checked: 'Đã kiểm tra lịch sử của các tập chưa rõ kết quả',
  phase: { queued: 'Chưa gửi', checking: 'Đang kiểm tra đích', sending: 'Đang gửi', saving: 'Đợi phản hồi',
    accepted: 'Đã nhận', unknown: 'Chưa rõ kết quả', failed: 'Lỗi xác định', blocked: 'Bị chặn' },
  tally: (done: number, total: number) => `${done}/${total} tệp đã nhận`,
  loading: 'Đang tải danh sách tập…', bad: 'Không đọc được dữ liệu tập của phần này.',
  special: 'Tệp có nhãn đặc biệt hoặc cách đánh số chưa rõ cần được ghép thủ công.',
  episode: (ordinal: number, label: string | null, name: string | null) =>
    [`Vị trí ${ordinal}`, label, name].filter(Boolean).join(' · ')
};
