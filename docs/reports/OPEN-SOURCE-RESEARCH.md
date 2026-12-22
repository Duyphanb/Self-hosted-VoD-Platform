# Yuumé Lab · 20 dự án đã khảo sát

**Mốc 22/12/2026.** Bảng ghi lại lý do chọn, hoãn hoặc loại từng hướng. Liên kết trỏ tới phiên bản khảo sát. Phiên bản chạy thử được ghi trong báo cáo tương ứng. Các nhãn dưới đây không cấp quyền thêm dependency hay thay hợp đồng.

| Dự án | Mức kiểm chứng | Dùng để làm gì | Kết luận hoặc điều cần kiểm |
|---|---|---|---|
| [kaegi/alass](https://github.com/kaegi/alass/tree/v2.0.0) | Đo | Căn lại khi giữa tập có đoạn được chèn thêm | Cải thiện ca cắt nhưng dịch cả bản đúng. Giữ ngoài luồng phát hành. |
| [smacke/ffsubsync](https://github.com/smacke/ffsubsync/tree/0.5.1) | Đo | Đối chứng bù lệch đều theo tiếng nói | Kiểm bản không lệch, drift và sai tập. Không tự sửa file. |
| [SubtitleEdit/subtitleedit](https://github.com/SubtitleEdit/subtitleedit/tree/v5.5.0) | Tham khảo | Biên tập và so lớp chữ trước khi xuất | Kiểm font và vị trí biển có thể mất khi đổi ASS. |
| [erengy/anitomy](https://github.com/erengy/anitomy/tree/v1.4.0) | Tham khảo | Đọc tên tập anime | Thử số tuyệt đối, ngoại truyện và tên nhiều mùa. Không suy mùa từ thứ tự franchise. |
| [guessit-io/guessit](https://github.com/guessit-io/guessit/tree/v4.5.5) | Tham khảo | Nhận dạng SxxExx | Ưu tiên quy tắc nhỏ trên trình duyệt. Tên file không chứng minh cùng cut. |
| [plussub/srt-vtt-parser](https://github.com/plussub/srt-vtt-parser/tree/v2.0.5) | Tham khảo | Hiển thị lỗi sớm cho SRT/WebVTT | Backend vẫn phải xác thực toàn bộ nội dung và quyền ghi. |
| [w3c/webvtt.js](https://github.com/w3c/webvtt.js/tree/986949ecadd60411ae889c4520d4d2a9847d9fb7) | Tham khảo | Đối chiếu cách phân tích WebVTT | So các ca dấu thời gian, thẻ lồng nhau và Unicode với giới hạn sản phẩm. |
| [video-dev/hls.js](https://github.com/video-dev/hls.js/tree/v1.7.5) | Thử phát | Xem trước và phát HLS | Mẫu chạy trên hls.js hiện có. Cần kiểm riêng header, hết phiên và đổi nguồn. |
| [ThaUnknown/jassub](https://github.com/ThaUnknown/jassub/tree/1.8.8) | Thử riêng | Phụ đề ASS, vị trí và karaoke | [#248](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/248) cần đo lần chữ đầu xuất hiện, seek, bộ nhớ, font và tương thích trình duyệt. |
| [bbc/peaks.js](https://github.com/bbc/peaks.js/tree/v3.4.2) | Tham khảo | Hiển thị biên độ và các mốc thoại | Đo bộ nhớ khi mở tập dài. Thử tính theo đoạn ngắn trước. |
| [bbc/audiowaveform](https://github.com/bbc/audiowaveform/tree/1.10.3) | Tham khảo | Tính trước dữ liệu sóng âm | Tăng lượt đọc và cần cơ chế bảo vệ, xóa theo asset. |
| [morpheus65535/bazarr](https://github.com/morpheus65535/bazarr/tree/v1.6.3) | Tham khảo | Trình bày danh sách tập thiếu phụ đề | Không tự gửi tên phim cho nhà cung cấp hay thêm dịch vụ tìm phụ đề. |
| [intro-skipper/intro-skipper](https://github.com/intro-skipper/intro-skipper/tree/12.0/v12.0.8.0) | Tham khảo | Nhận dạng đoạn mở đầu lặp lại | [#377](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/377) ưu tiên mốc do Admin xác nhận. Đo cả trường hợp đổi bài giữa mùa. |
| [acoustid/chromaprint](https://github.com/acoustid/chromaprint/tree/v1.6.2) | Tham khảo | So âm thanh lặp | Nhạc nền có thể trùng dưới thoại. Rà tùy chọn FFT và quyền trước khi thử. |
| [MediaArea/MediaInfo](https://github.com/MediaArea/MediaInfo/tree/v26.12) | Tham khảo | Đối chiếu codec và track với ffprobe | Chỉ cần khi kết quả probe bất nhất. Tránh ghi tên file cá nhân. |
| [Breakthrough/PySceneDetect](https://github.com/Breakthrough/PySceneDetect/tree/v0.7.4) | Tham khảo | Chọn thumbnail gần ranh giới cảnh | So với ADR-020 trên hình đen, hình mờ, spoiler và chi phí quét. |
| [Netflix/vmaf](https://github.com/Netflix/vmaf/tree/v3.2.1) | Đo | Chấm độ giống nguồn sau encode | Dùng libvmaf qua FFmpeg. Kiểm thời gian từng hình trước khi so. |
| [grafana/k6](https://github.com/grafana/k6/tree/v2.4.0) | Tham khảo | Tải người xem đồng thời | [#233](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/233) cần request thật trên môi trường riêng, kèm trình duyệt quan sát. |
| [jellyfin/jellyfin](https://github.com/jellyfin/jellyfin/tree/v12.4) | Tham khảo | Bố cục thư viện và mùa | Giữ mô hình quyền của Yuumé khi lọc phim và tập ẩn. |
| [tus/tus-js-client](https://github.com/tus/tus-js-client/tree/v4.3.1) | Đã rút | Tiếp tục upload sau khi mất mạng | [#379](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/379) rút kế hoạch giao thức. Tiến độ xem phim là chức năng độc lập. |

## Đọc kết quả theo câu hỏi

- **Có thể giao cả mùa cho máy tự ghép và duyệt không?** [Thử nghiệm giọng nói, dịch và căn giờ](../testing/AI-VIETSUB-BENCHMARK.md) giải thích vì sao phải giữ ca mơ hồ cho Admin. [Mẫu ghép tập](../design/mockups/vietsub/README.md) minh họa hành trình của file đã chọn.
- **Có cần render ASS cho MVP?** [Thử nghiệm renderer của #380](https://github.com/Duyphanb/Self-hosted-VoD-Platform/blob/353595d2676d17a1c3cb68aa5ff8f4b3a8c7d9e6/docs/testing/VIETSUB-LAB.md) ghi nhận 5/6 ảnh chụp đầu của ASS chưa có thoại dù đã báo sẵn sàng. Cần phân biệt nạp thư viện và lúc thấy chữ. Giữ WebVTT cho luồng chính.
- **Đổi 720p sang 1080p có đáng không?** [So sánh chất lượng video](../testing/VIDEO-QUALITY-BENCHMARK.md) ghi mức cải thiện và chi phí. Dùng [các mốc quyết định](FUTURE-IMPROVEMENTS.md) để xác định việc tiếp theo.

## Giới hạn của cuộc khảo sát

Khảo sát dựa trên metadata GitHub, tag và README ở thời điểm kiểm tra. Có dữ liệu README cho 19 dự án. Với Intro Skipper, lần đọc README theo tag trả 404 nên chỉ dùng trang dự án và metadata phát hành. Tình trạng bảo trì và giấy phép có thể thay đổi. Không xem một tag mới là lý do nâng phiên bản đang dùng.

Trước khi đề xuất tích hợp, kiểm lại gói thực tế, nguồn phát hành, phiên bản, quy trình cài đặt và quyền phân phối của các thành phần đi kèm. Ví dụ, cần xem cả WASM, libass và font với JASSUB, lựa chọn FFT khi build [Chromaprint](https://github.com/acoustid/chromaprint/blob/v1.6.2/LICENSE.md) và điều khoản patent của [VMAF](https://github.com/Netflix/vmaf/blob/v3.2.1/LICENSE). Không đưa binary, font, lời thoại hoặc khóa truy cập vào báo cáo.
