export const contentTypeLabels = {
  MOVIE: 'Phim lẻ',
  TV_SEASON: 'Mùa phim bộ',
  OVA: 'OVA',
  ONA: 'ONA',
  SPECIAL: 'Tập đặc biệt'
} as const;

export const catalogStatusLabels = {
  DRAFT: 'Bản nháp',
  PUBLISHED: 'Đã xuất bản',
  ARCHIVED: 'Đã lưu trữ'
} as const;

export const catalogAdminCopy = {
  franchises: 'Loạt phim',
  newFranchise: 'Thêm loạt phim',
  editFranchise: 'Sửa loạt phim',
  noFranchise: 'Không thuộc loạt phim',
  episodes: 'Tập phim',
  newEpisode: 'Thêm tập phim',
  editEpisode: 'Sửa tập phim',
  empty: 'Chưa có mục nào.',
  loading: 'Đang tải…',
  loadError: 'Không thể tải dữ liệu.',
  saveError: 'Không thể lưu thay đổi.',
  name: 'Tên',
  slug: 'Slug',
  description: 'Mô tả',
  synopsis: 'Tóm tắt',
  episodeLabel: 'Nhãn tập',
  titleType: 'Loại nội dung',
  partLabel: 'Nhãn phần',
  partOrder: 'Thứ tự trong loạt phim',
  parts: 'Các phần',
  publishGuard: 'Bạn có thể chuẩn bị và xuất bản từng tập. Tựa phim sẽ mở xuất bản khi có trang xem tập.',
  status: 'Trạng thái',
  save: 'Lưu',
  cancel: 'Hủy',
  edit: 'Sửa',
  archive: 'Lưu trữ',
  archiveFranchise: 'Lưu trữ loạt phim? Các tựa phim giữ nguyên trạng thái.',
  archiveEpisode: 'Lưu trữ tập phim? Video và lịch sử vẫn được giữ.',
  up: 'Lên',
  down: 'Xuống',
  upload: 'Tải video lên',
  noVideo: 'Chưa có video'
} as const;
