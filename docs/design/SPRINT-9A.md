# Yuumé · Giao diện Sprint 9A · 31/12/2026

Owner chọn gộp hai phần thiết kế R4 vào [PR #393](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/393).
[Issue #392](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/392) theo dõi riêng Trang chủ.
PR01 và PR02 dưới đây là ký hiệu kế hoạch R4. [Backlog](../requirements/BACKLOG.md) và
[các ADR](../architecture/README.md) vẫn quản lý nghiệp vụ, phụ thuộc và điều kiện phát hành.

## Đối chiếu thiết kế đã duyệt với hợp đồng hiện hành

| Phần | Màn | Quyết định áp dụng trong 9A |
| --- | --- | --- |
| PR01 · A01 | Khung chung | Viewer và Studio dùng chung thành phần điều hướng, tài khoản, tìm kiếm hoặc liên kết theo quyền. Giữ thao tác bàn phím, focus, vùng bấm cảm ứng và bố cục khi tăng cỡ chữ. |
| PR02 · A02 | 02 · H1–H9 | Header tối, Hero hòa nền, chu kỳ 2,5 giây, dừng và chuyển thủ công, tôn trọng giảm chuyển động của hệ điều hành. Xem nhanh theo thao tác hoặc khi dừng chuột. Không tự phát hay tải hàng loạt trang phim. |
| PR02 · A02 | 03 · K1–K5 | Khám phá, Anime và Tìm kiếm giữ bộ lọc M3, thứ tự máy chủ và 24 tựa mỗi trang. Từ khóa chỉ đi trong fragment và nội dung POST. Khi quay lại, phục hồi vị trí và focus nếu kết quả còn tồn tại. |
| PR02 · A03 | 04 · D1–D7 | Tách hành động phát, theo dõi, danh sách và đánh giá. Dùng đúng tập, kể cả khi vị trí là 0 giây. Phần, tập và trạng thái phát tuân theo ADR-009 và ADR-013. |
| PR02 · A03 | 06 · L1–L7 | Thư viện Soft Dark. Giữ phân trang từng mục, phân biệt trạng thái theo dõi với tiến độ. Ẩn khỏi Tiếp tục xem bằng PUT theo ADR-022 D5, giữ lịch sử. Chưa có thao tác hoàn tác sau khi ghi. |
| PR01 · A04 | 07–08 · S1–S6 | Owner giữ chuyển hướng từ `/admin` đến `/admin/titles`. Tìm trong 20 tựa của trang hiện tại. Giữ lọc, sắp xếp, phân trang máy chủ và đường về. Không thêm Tổng quan hoặc quyền mới. |
| PR01 · A04 | 22 · P1–P6 | Điều hướng nội trang. Tên lưu qua PUT hiện có, email chỉ đọc, vai trò theo phiên, chữ đầu theo tên đã lưu. Đăng xuất trong menu. Tùy chọn trình phát lưu trên trình duyệt theo tài khoản, có dự phòng trong tab. |
| PR01 · A01 | 05 · Kiểm tra hình thức | Dùng khung Viewer. Giữ [bố cục M7](OWNER-UI-REFINEMENT-2026-12-17.md), danh sách tập gọn, điều khiển, HLS và quyền phát. Review chuyên sâu thuộc 9C và 9D. |

### Các giới hạn khi áp dụng mẫu

- [ADR-015 D14, D20](../architecture/adr/ADR-015.md) và [ADR-021 D4](../architecture/adr/ADR-021.md)
  giữ nội dung ghim và hàng cá nhân trước hàng khả dụng. Chỉ đọc tab đang chọn. Hero trống dẫn tới kho phim.
  UPDATE dùng mốc nội bộ, gom theo tựa và liên kết đúng tập. Không thêm giờ sự kiện, xếp hạng ngoài hoặc dữ liệu giả.
- [ADR-020 D2–D3](../architecture/adr/ADR-020.md) giữ ngân sách ảnh và quyền truy cập. Khi Tiếp tục xem
  chỉ có poster, đặt ảnh 2:3 trong khung 16:9. Không lấy thêm ảnh bằng hàng loạt yêu cầu Detail.
- [ADR-022](../architecture/adr/ADR-022.md) tách lưu nhanh khỏi các trạng thái theo dõi khác.
  Chỉ cho phép lưu hoặc bỏ lưu khi biết trạng thái là trống hoặc PLANNING và kiểm tra lại trước khi ghi.
  API chưa có ghi có điều kiện. Thay đổi từ thiết bị khác giữa lần đọc cuối và lần ghi vẫn có thể xung đột.
- [ADR-018 D3, D6, D8, D10](../architecture/adr/ADR-018.md) giữ phím tắt và hai chế độ điều khiển theo bản build.
  Auto Next mặc định bật, đếm 3 giây. Bảy tốc độ từ 0,5× đến 2× áp dụng khi mở trình phát lần sau.
  Khôi phục mặc định chỉ đặt lại Auto Next và tốc độ 1×. Giữ âm lượng, tắt tiếng, chế độ rạp và dữ liệu cá nhân.

## Quyết định kế hoạch sau 9A

**Giao diện trước MVP.** Owner chọn hiển thị “Giao diện · Sắp có” chỉ trong thiết lập tài khoản.
Đây là nhãn tĩnh trong 9A. Sau 9G–9H, duyệt chức năng và phạm vi lưu, kiểm bàn phím, điện thoại và khả năng
tiếp cận. Phải thay nhãn bằng chức năng thật trước MVP. Hai mức Thoáng/Gọn vẫn là đề xuất, chưa chốt theme
hay cách lưu. Giữ tùy chọn giảm chuyển động của hệ điều hành, không thêm công tắc riêng cho Hero.

**Ảnh đại diện sau này.** Owner ưu tiên phương án C khi có ảnh chỉnh sửa được. Hồ sơ và menu dùng cùng ảnh,
quay về chữ đầu nếu thiếu, lỗi hoặc đã xóa. Chưa ấn định mốc. Trước khi làm cần quyết định riêng về chủ sở hữu,
định dạng và dung lượng, xác thực tệp, phục vụ ảnh, ACL, cache, thay thế, xóa, dọn tệp, sao lưu và cách ly tài khoản.

**Một đường âm thanh trước.** Giữ V1 theo [ADR-016 D9](../architecture/adr/ADR-016.md). Chọn đường mặc định
hợp lệ hoặc đường hợp lệ đầu tiên. Không suy ngôn ngữ từ thể loại. Kiểm đúng tiếng trên bản đích khi QA.
Nguồn không có tiếng vẫn là video-only. Giữ nguồn gốc, Vietsub và hardsub.

[Lịch Sprint 9 đã duyệt](../requirements/SPRINT-9.md) ghi phần dời ở PR13–14, phần phụ đề giữ lại và điều kiện
cho PR24, PR29, PR31, PR35 và PR37. Đây là quyết định về kế hoạch, chưa xác nhận triển khai các nhóm sau 9A.
Các mục kiểm tay DoD 12, 14, 20 và 26 vẫn để sau Sprint 9.
