export const studio = {
  franchise: 'Phim lẻ trong loạt phim', parts: 'Phần phim và số tập',
  draftBack: 'Tạo nháp và quay lại', draftSeries: 'Tạo nháp và quản lý tập', draftMovie: 'Tạo nháp và tải video',
  expected: 'Số tập dự kiến chỉ để tham khảo. Bạn có thể tạo thêm tập và tập đặc biệt theo nhu cầu.',
  createUnknown: 'Chưa xác định được kết quả tạo phim. Hãy kiểm tra mã phim trong Kho phim trước khi gửi lại.',
  checkLibrary: 'Mở Kho phim ở thẻ mới', checked: 'Tôi đã kiểm tra và chưa có phim này',
  planned: 'Dự kiến', created: 'Đã tạo', published: 'Tập công khai', playable: 'Có thể phát',
  batch: 'Tải video theo lô', movieWithdraw: 'Hãy đưa phim lẻ về bản nháp trước khi thay video.',
  episodeWithdraw: 'Chỉ rút công khai tập này trước khi thay video. Các tập khác vẫn giữ nguyên.',
  mustWithdraw: 'Đích tải phải là bản nháp. Hãy kiểm tra lại phim lẻ hoặc tập đã chọn.',
  changed: 'Đích tải đã thay đổi. Hãy tải lại dữ liệu và kiểm tra tập trước khi tiếp tục.',
  ready: 'Bản đang phát vẫn giữ nguyên khi tải và mã hóa. Mở Phiên bản của tập để xem thử, kiểm tra Vietsub và chọn bản phát.',
  limits: 'Giới hạn 2.048 MiB tính cả dữ liệu multipart. Tệp đúng 2.048 MiB sẽ vượt giới hạn yêu cầu.',
  match: (file: string, label: string) => `${file} → ${label}`,
  busy: 'Lô video đang chạy. Chờ lô kết thúc trước khi gửi tệp khác.',
  unknown: 'Đối soát trong lịch sử của đúng tập. Không gửi lại khi chưa rõ kết quả.',
  replace: 'Đã đối soát và xác nhận có thể gửi lại',
  receipt: 'Tệp đã nhận còn phải mã hóa. Nếu mã hóa lỗi, hãy thử lại trong hàng đợi bằng chính video đó.'
};
