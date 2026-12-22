# Sau Sprint 8 · Những quyết định cần quay lại

Bản tổng hợp ngày 22/12/2026, phục vụ lập kế hoạch. Tra [backlog](../requirements/BACKLOG.md) và [chỉ mục hợp đồng](../INDEX.md) trước khi triển khai. Các đề xuất dưới đây không tự thêm tính năng, thay đổi mốc phát hành hoặc xác nhận đã nghiệm thu. Mở lại issue gốc để xem trạng thái mới nhất.

## Những việc đã có nơi theo dõi

| Khi nào | Kết quả cần có | Nơi theo dõi |
|---|---|---|
| Thiết kế Sprint 8 | Vietsub khi phát hành, Preview chỉ đọc, Collections và Hero. Rút kế hoạch tiếp tục upload sau mất mạng, giữ giới hạn một lần 2048 MiB và bài thử 2 GB. 8 GiB cần quyết định mới | PR [#380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/380), [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247), [#306](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306), [#379](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/379), [#180](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/180) |
| P17 và P18 | Gắn phụ đề với đúng lần encode, duyệt theo phiên bản, xem trước riêng, ghép mùa, chỉnh giờ và phát. Kiểm thử hardsub và phụ đề rời trên trình duyệt thật | [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247) và [mẫu thao tác](../design/mockups/vietsub/README.md) |
| P26 | Bộ sưu tập, thứ tự ghim, Hero, lọc nội dung ẩn trước khi đếm và xử lý đích không phát được | [#306](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/306) |
| P28 | Kiểm lại ảnh, Detail A, dịch chuyển bố cục Home, bàn phím, mobile và khả năng truy cập trên main. Ghi phần đã chứng minh và phần còn thiếu riêng | [#303](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/303), [#304](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/304), [#307](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/307) |
| S5, Sprint 9 | Mở rộng Preview từ bản READY hiện hành sang các bản được giữ. Xác minh kích hoạt, thu hồi, khôi phục và tiến độ. Thử thu hồi một bản chờ khi bản đang phát vẫn hợp lệ, kể cả ngoại lệ mất quyền dùng chung | [#371](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/371) sau [#168](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/168) |
| 9.7 và 9.8 | Admin xác nhận mốc Opening, Ending và chương. Người xem chủ động bấm bỏ qua. Giữ cảnh sau credit, kiểm chuyển tập, đổi bản, không có mốc và tua đúng biên | [#377](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/377) rồi [#378](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/378), sau S5 |
| Trước khi vận hành | Kiểm dung lượng, thời gian encode, tải thực tế và trải nghiệm phát. Kiểm riêng xử lý ảnh đồng thời bật/tắt và phục hồi | [#124](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/124), [#137](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/137), [#190](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/190), [#232](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/232), [#233](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233) |

### Khi chuẩn bị Sprint 9

Ở P28, hỏi người sử dụng thao tác nào còn bất tiện nhất. Ghi lại từng màn hình, số bước, thiết bị và ảnh hưởng. Ưu tiên sửa lỗi chặn thao tác, lỗi khả năng truy cập và trải nghiệm nghiêm trọng ngay khi phát hiện. Rà nhẹ component, style trùng, độ trễ, dung lượng JS, test và thời gian CI. Chỉ đề xuất cắt giảm khi chứng minh vẫn giữ độ phủ.

Nhóm các thay đổi đã chọn thành Epic → issue con → PR. Gắn phụ thuộc và cách nghiệm thu cho mỗi phần. Tận dụng issue sẵn có. Đến cuối Sprint 9 cần kế hoạch UI/UX riêng trước khi làm lại giao diện toàn hệ thống.

## Hình ảnh và chất lượng phát

| Quan sát thực tế | Hướng thử | Khi nào dừng |
|---|---|---|
| Poster ở Detail chưa đủ nét | Sau Sprint 9 so mù 576×864, 960×1440 và 1080×1620 với anime đủ chi tiết ở kích thước hiển thị và mật độ điểm ảnh thật. So thêm WebP giữ độ phân giải nguồn cho poster và banner. Giữ ảnh nhỏ cho danh sách và cỡ frame hiện tại | Không thêm cỡ mới khi chỉ thấy khác lúc phóng to hoặc không bù được chi phí byte, giải mã và thời gian tải |
| Nguồn Full HD, CPU encode là điểm nghẽn | Theo 9.14 thử remux với nguồn đủ điều kiện, giải mã kiểm từng đoạn, dự phòng encode. Đối chiếu A1 với [phép đo PC](../testing/VIDEO-QUALITY-BENCHMARK.md) | Remux giữ bitrate gốc nên không giải quyết thiếu băng thông. Không tự nâng mặc định, xóa nguồn hay encode lại kho |
| Chỉ có nguồn độ phân giải thấp | Có thể so [Anime4K](https://github.com/bloc97/Anime4K) lúc phát và [Real-ESRGAN AnimeVideo-v3](https://github.com/xinntao/Real-ESRGAN) ngoại tuyến trên mẫu có quyền. So đường nét, chữ, nhấp nháy, tài nguyên và chất lượng ở tốc độ thường | Hai công cụ chưa được đo trong dự án. Giữ nguyên quy tắc worker không upscale |
| Muốn xác định số người có thể xem ổn định | [#233](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233) dùng máy tạo tải riêng trên môi trường A1 thử nghiệm qua Nginx và proxy xác thực. Thử 1/2/5/10 người, 10 phút mỗi mức, kèm upload và encode, chạy bền ít nhất 30 phút. Đo khởi động, khựng, hồi phục sau tua và lỗi bằng trình duyệt thật | Phép nhân người xem với bitrate chỉ ước lượng đường truyền. Chưa có số người phục vụ được xác nhận |

## Phụ đề và điều hướng

- [#248](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/248) giữ phần ASS/JASSUB. Với track nhúng và OCR, chỉ mở nghiên cứu riêng nếu thiếu nguồn chữ phù hợp. Kiểm quyền, nguy cơ mất vị trí biển, lỗi font và xung đột với hardsub. [Thử nghiệm trước](../testing/AI-VIETSUB-BENCHMARK.md) chưa cho phép dịch hoặc tự sửa thời gian trên server.
- Chỉ cân nhắc lại dịch tự động khi có mẫu Nhật/Anh cùng cut, bản chuẩn hợp lệ và cách chấm công sửa tay. Thử bảng tên, quan hệ nhân vật, thuật ngữ và câu lân cận. Đo tổng thời gian trên phần cứng hiện có và xác minh quyền trước khi dùng dịch vụ ngoài.
- Gợi ý mốc từ âm thanh lặp là nghiên cứu tùy chọn. Thử đối chứng tập không OP, đổi bài và nhạc dưới thoại. [Khảo sát công cụ](OPEN-SOURCE-RESEARCH.md) không tạo phụ thuộc mới cho [#377](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/377) hoặc [#378](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/378).

## Metadata và giao diện có điều kiện

1. **Xác minh nguồn trước.** Đối chiếu lịch [#245](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/245) và [#246](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/246) với milestone Metadata and Upload khi lập Sprint 9. Khi chuẩn bị ADR-014, kiểm quyền lưu, hiển thị, cập nhật và thu hồi riêng cho metadata, ảnh, credits, điểm và hạng.
2. **Detail mở rộng sau [#246](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/246).** Xác minh liên kết nhân vật với diễn viên lồng tiếng, ngôn ngữ, vai trò, staff và studio. Sau đó mới thiết kế nhập liệu có duyệt, API phân trang và tab giao diện. Thử dữ liệu thiếu, liên kết trực tiếp, Back/Forward, focus và reflow 320 px. Giữ nút xem, chọn tập và phim tương tự.
3. **Hạng năm hoặc mùa.** MU.9/MU.10 đã đề cập điểm ngoài và Top Rated. Chỉ hiển thị hạng nếu nguồn xác định phạm vi so sánh, định dạng, thời điểm, độ phủ, đồng hạng và cách xử lý dữ liệu cũ. Không suy hạng từ điểm hoặc từ kho nội bộ. Nếu đạt, kiểm Browse có lọc, sắp xếp ổn định trước phân trang và URL quay lại đúng trạng thái.
4. **Danh sách tập và thư viện.** Giữ danh sách chi tiết hiện có. Chỉ thử lưới số tập khi xuất hiện khó khăn tìm tập ở xa. So thời gian, lỗi chọn nhầm, bàn phím và mobile. Smart Lists, Follow và Notifications không tự đi vào Sprint 8.

Khi một đề xuất có đầu ra đo được và được chọn triển khai, liên kết tới issue phụ trách thay vì duy trì thêm một bảng tiến độ ở đây.
