# 720p hay 1080p cho phim mới?

**Giữ 720p trong khi phát triển. Đo lại 1080p trên máy đích trước khi nhập kho hàng loạt.** Thử nghiệm [#124](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/124) trên PC cho thấy bản 1080p gần nguồn hơn ở cả bảy nhóm cảnh. VMAF trung bình tăng 5,842 điểm. Dung lượng HLS tăng 57,6%, thời gian encode gấp 2,08 lần và đỉnh bộ nhớ tiến trình gấp 1,73 lần.

## Một đoạn anime, hai cấu hình

Ngày 22/12/2026, mỗi cấu hình một lượt trên Windows x64, Core i5-10400F. Đối chiếu cấu hình worker tại `246b5f9`. Đây là phép đo FFmpeg độc lập. Thử nghiệm không chạy JVM, hàng đợi, xác thực, kiểm soát dung lượng hoặc hạ tầng A1.

| Chỉ số trên 21 giây | 1280×720 | 1920×1080 |
|---|---:|---:|
| VMAF trung bình trên 504 hình | 91,527 | 97,369 |
| VMAF thấp nhất, cùng hình 231 | 87,652 | 95,236 |
| Video, kb/s | 647,44 | 1.113,03 |
| HLS gồm tiếng và playlist, byte | 2.163.217 | 3.409.845 |
| HLS trung bình, kb/s | 824,08 | 1.298,99 |
| Thời gian chạy FFmpeg, giây | 15,934 | 33,136 |
| Bộ nhớ đỉnh FFmpeg, MiB | 251,59 | 435,20 |

### So sánh theo cảnh

| Khoảng thời gian, giây | Chi tiết cần xem | 720p | 1080p |
|---|---|---:|---:|
| 0–4 | Rèm đỏ, kính | 88,484 | 96,107 |
| 4–6 | Chữ trên nền sáng | 91,240 | 96,592 |
| 6–10 | Cửa tàu, hoa và bầu trời | 92,248 | 98,672 |
| 10–14 | Nhân vật cử động | 91,154 | 96,531 |
| 14–16 | Tương phản tối ở máy quét | 94,474 | 98,292 |
| 16–18 | Tóc và trần văn phòng | 90,796 | 97,564 |
| 18–21 | Góc nghiêng và nền tường | 93,836 | 98,200 |

Xem ở tốc độ thường trên màn hình mục tiêu trước khi dừng ở 9,625 giây (hình 231 tính từ 0). So cả nguồn để nhận ra lỗi đã có sẵn. Các khoảng trên lấy đầu và loại cuối. Điểm tổng hợp tính theo từng khung. Một điểm cao có thể phản ánh cả việc giữ lại lỗi nén cũ.

## Cách đối chiếu

1. Nguồn [trailer こうしす！ tập 3 phần 1](https://commons.wikimedia.org/wiki/File:%E3%80%90%E4%BA%88%E5%91%8A%E7%B7%A8%E3%80%91%E3%81%93%E3%81%86%E3%81%97%E3%81%99%EF%BC%81%E7%AC%AC3%E8%A9%B1Part1_10%E6%9C%8831%E6%97%A5%E5%85%AC%E9%96%8B%E4%BA%88%E5%AE%9A.webm), [OPAP-JP contributors](https://opap.jp/contributors/kosys_ep03), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). SHA-256 `ecebaf4b8d61194f3667c3c8ca2db463936f5771af6551bab0073d593b61d749`. Bản phát hành VP9/Opus 30,10 giây, 1920×1080, SDR BT.709, SAR 1:1, 24 fps. Không có bản master để suy ra độ nét ban đầu.
2. Lấy 21 giây đầu, cùng hai luồng hình và tiếng. FFmpeg 9.0.2, libx264 High, yuv420p, medium, CRF 23, VBV 4000k/8000k, fpsmax 60, một luồng lọc và một luồng encode. AAC-LC stereo 128k, 48 kHz. HLS VOD MPEG-TS gồm 6 + 6 + 6 + 3 giây. Chỉ đổi hộp scale. Tính bitrate HLS bằng tổng byte nhân 8 chia cho 21.000.
3. Đối chiếu hình giải mã từ HLS và MP4 chép nguyên video. Kiểm đủ 504 hình và cùng thứ tự. Sau trừ gốc, sai lệch mốc thời gian với n/24 tối đa 0,3334 ms ở nguồn và dưới 0,001 ms ở đầu ra. Chỉ sau bước này mới đặt `settb=AVTB,setpts=N/(24*TB)` ở hai phía. Áp dụng cách căn này cho dữ liệu khác bản dựng hoặc tốc độ khung thay đổi có thể cho kết quả sai.
4. Chỉ khi chấm mới phóng đầu ra 720p bằng Lanczos lên 1920×1080. Với libvmaf `f85a8536`, model `vmaf_v0.6.1`, đưa hình đã nén trước hình tham chiếu và chấm mọi khung. Đo thời gian và đỉnh working set riêng của FFmpeg, loại thời gian tính điểm.

## Trước khi đổi mặc định

- [#124](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/124) đo lại trên A1 arm64 với cùng đầu vào ở hai cấu hình, mẫu dài, cảnh hành động, chuyển sắc tối và chi tiết mảnh. Owner xem đầu ra đồng bộ. Chưa có nghiệm thu thị giác.
- [#233](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233) kiểm các yêu cầu thật qua Nginx, backend và kho riêng tư. So cả lúc có upload và encode. Dùng trình duyệt quan sát thời gian mở, giật và phục hồi sau tua. Chưa đo sức tải ở đây.
- [#137](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/137) và [#190](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/190) tính theo tổng phút, bitrate, bản lưu nguồn và dự phòng đĩa. Số tựa phim không phản ánh số tập.
- Theo [backlog](../requirements/BACKLOG.md), còn cần G1–G6, 9.9 và phát 1080p thật. Nếu chỉ nghẽn CPU encode, 9.14 thử remux nguồn tương thích và kiểm giải mã từng đoạn. Remux giữ bitrate hình. Nếu nghẽn mạng hoặc đĩa, phải đo lại cấu hình truyền và lưu trữ. Giữ nguyên kho cũ và quy tắc không phóng nguồn thấp.
