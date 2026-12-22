# Vietsub · Từ thư mục của một mùa đến màn hình xem

**Tham chiếu thiết kế cho [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247).** Đây là ảnh chụp prototype ngày 22/12/2026. Các màn hình dùng dữ liệu mẫu, nút xác nhận chỉ thay đổi trạng thái trong bộ nhớ. [PR thiết kế](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380) mô tả hợp đồng được chọn. Kiểm tra phiên bản hợp đồng đã merge khi triển khai.

![Ba tập mẫu. Tập 1 đã ghép, tập 2 có hai bản phụ đề cần chọn và tập 3 thiếu Vietsub. Nút kiểm tra chờ Admin chọn file.](season.jpg)

Ảnh minh họa trong banner lấy từ [Sintel](https://durian.blender.org/sharing/), © copyright Blender Foundation | durian.blender.org, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Đã trích khung hình, cắt và đặt vào giao diện mẫu. Ba tên tập là tình huống mô phỏng từ một phim lẻ.

## Thử với tập 2

| Bước của Admin hoặc người xem | P18 hiển thị | P17 bảo đảm |
|---|---|---|
| 1. Ghép mùa | Chọn tựa tương ứng với mùa. Đọc tên file cục bộ và gợi ý số tập. Tập 2 chờ chọn giữa hai bản. Tập 3 vẫn là nháp | Kiểm đúng tựa, tập và lần encode cho từng thay đổi |
| 2. Kiểm tra chữ | Chọn SRT mẫu. Hai khoảng 2.250–5.500 ms và 5.000–10.800 ms chồng 500 ms. Chỉ ra hai dòng và cho chọn lại bản VTT hợp lệ | Từ chối nội dung sai trước khi thay dữ liệu cũ. SRT và WebVTT hợp lệ đều dùng được |
| 3. Nghe thử | Hiện thanh sóng âm, các câu và điểm tua nhanh. Kiểm đầu, sau OP, giữa, cuối và các cảnh bị đánh dấu trên đúng bản | Bảo vệ từng request Preview. Chỉ cho Admin xem bản READY hiện hành kể cả khi còn nháp trước S5. Ghi audit, không ghi lịch sử xem |
| 4. Chỉnh giờ | Thử cho chữ trễ 1.000 ms rồi khôi phục. Nếu chữ vốn trễ đều 1.000 ms thì dịch sớm 1.000 ms. Khi chỉ lệch sau một cảnh cắt, dừng chỉnh toàn tập | Kiểm phiên bản khi lưu và hoàn tác. Chặn ghi đè khi có sửa xen giữa. Thay đổi mốc làm mất hiệu lực duyệt cũ |
| 5. Xem như khán giả | Kiểm Vietsub luôn hiện, chuyển tập và tua. Với hardsub, giữ chữ đã nằm trong hình và không thêm lớp chữ | Chỉ phát hành sau xác nhận hợp lệ cho đúng phim hoặc tập. Mở Preview không tự duyệt. Người xem không truy cập được video ẩn |

**Khi thiếu dữ liệu**, báo rõ file hoặc tập cần xử lý. Không lấy câu mặc định, không chuyển âm thầm sang bản encode khác. Nút khôi phục trước khi lưu dùng bản gần nhất từ máy chủ. Sau khi lưu chỉ hoàn tác một bước nếu phiên bản vẫn khớp.

## Đã thử đến đâu?

Mẫu dùng các thành phần giao diện Yuumé tại `246b5f9` và đoạn HLS stereo 34 giây trong bộ nhớ. Đã kiểm trên Chrome ở 320, 390 và 1340 px với luồng đổi file lỗi, tua, chỉnh giờ, khôi phục và xem thử. Đoạn HLS 5.1 gặp lỗi trong mẫu, chưa xác định nguyên nhân. Bản minh họa không kết nối API hay tài khoản thật.

P17/P18 cần thử trên ứng dụng có xác thực với cả Chrome và Firefox, quyền bị thu hồi giữa hai đoạn, đăng xuất, đổi asset, mất phụ đề tạm thời, DPI cao, phóng chữ, bàn phím, toàn màn hình và PiP. Tách riêng kiểm tra độ khớp phụ đề khỏi [khả năng tự căn giờ](../../../testing/AI-VIETSUB-BENCHMARK.md). Nút bỏ qua OP/ED có kế hoạch riêng tại [#377](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/377) và [#378](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/378).
