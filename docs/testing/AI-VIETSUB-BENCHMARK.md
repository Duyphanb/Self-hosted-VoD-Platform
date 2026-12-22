# Chuẩn bị Vietsub và kiểm tra khớp giờ

**Kết luận cho [#247](https://github.com/Duyphanb/Self-hosted-VoD-Platform/issues/247).** Ưu tiên Vietsub có quyền, đúng tập và đúng bản dựng. Cho Admin nghe thử trước khi xác nhận. Giữ bước nhận dạng, dịch và căn tự động bên ngoài ứng dụng. Một câu có thể đúng thời gian nhưng sai nghĩa. Một danh sách đủ số dòng cũng có thể chưa được dịch.

Đo ngày 21–22/12/2026 tại mốc `246b5f9` trên Windows x64, Core i5-10400F, 15,93 GiB RAM. Mỗi cấu hình chạy một lượt. Tất cả số liệu là quan sát trên PC, chưa đo hệ thống triển khai. Xem [luồng Admin và Player](../design/mockups/vietsub/README.md), [hồ sơ công cụ](../reports/OPEN-SOURCE-RESEARCH.md) và [thử nghiệm FFsubsync, JASSUB của PR thiết kế](https://github.com/Duyphanb/Self-hosted-VoD-Platform/blob/353595d2676d17a1c3cb68aa5ff8f4b3a8c7d9e6/docs/testing/VIETSUB-LAB.md).

## Chọn nguồn trước khi xử lý

Trong mẫu chủ đích 21 tựa, chỉ xét mùa đầu khi có nhiều mùa, 9 trang danh mục có nút tải quan sát trực tiếp và 12 tựa khác chỉ có kết quả lập chỉ mục. Không tải gói để xác minh. Chưa biết có đủ tập, đúng bản dựng, đúng định dạng hay quyền sử dụng hay không. Không suy ra tỷ lệ phủ của cả kho. Một nhãn MKV trong tên bản phát hành cũng chưa chứng minh có file video hoặc track Việt.

1. Kiểm tra quyền và bản dựng. Nếu có Vietsub rời, kiểm tra mốc trên đúng HLS. Nếu thoại Việt đã nằm trong hình, kiểm tra độ đọc được và không chồng thêm lớp chữ.
2. Nếu chỉ có văn bản Nhật hoặc Anh kèm thời gian, ưu tiên giữ ID và mốc gốc để biên tập bên ngoài. Nếu chỉ có văn bản thuần, cần tạo mốc trước khi nhập. Giữ nháp khi chưa đủ điều kiện phát hành.
3. Chỉ cân nhắc nhận dạng giọng nói (ASR) khi thiếu track chữ. Khâu này tạo bản chép lời theo tiếng nguồn. Dịch sang tiếng Việt là phép thử riêng.

## Từ tiếng Nhật tới bản nháp

Nguồn [こうしす！ #2, OPAP-JP, 2016](https://opap.jp/contributors/kosys_ep02) theo [thông tin của tác giả](https://kosys.opap.jp/introduction/) và [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Đối chiếu [bản Commons](https://commons.wikimedia.org/w/index.php?oldid=1133692522) VP9/Opus 1.584,188 giây, SHA-256 `b797f1e04fea98d798db6655e768c796099e74d8e6f3e56a512264794c6d59c5`. Dùng đúng 23.040.000 mẫu mono đầu ở 16 kHz, dài 24 phút liên tục, gồm cả nhạc và khoảng lặng.

[Whisper Small](https://huggingface.co/Systran/faster-whisper-small/tree/536b0662742c02347bc0e980a01041f333bce120) qua faster-whisper, CTranslate2 4.9.4, CPU INT8, 6 luồng, beam 5, tự nhận ngôn ngữ, bật phát hiện giọng nói (VAD) và mốc từ. Tổng các bước **404,081 giây**, trong đó 383,992 giây cho suy luận và ghi kết quả. Bộ nhớ tiến trình cao nhất quan sát được 1.346.506.752 byte, lấy mẫu mỗi 250 ms. Có 470 đoạn, 129 đoạn ngắn hơn một giây. Khoảng cuối 53,8 giây cần nghe lại. Thiếu bản chép lời chuẩn cùng cut và người chấm tiếng Nhật nên chưa có tỷ lệ lỗi ký tự, số câu thiếu hay tổng công sửa.

Thử riêng 20 đoạn đầu bằng [Qwen2.5 1.5B Instruct, Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/91cad51170dc346986eccefdc2dd33a9da36ead9) và [llama.cpp b13565](https://github.com/ggml-org/llama.cpp/releases/tag/b13565) offline. Cả hai lượt trả đủ 20 ID nhưng mọi dòng còn chữ Nhật hoặc Hán.

| Hướng dẫn | Thời gian cả lô | Dòng giữ nguyên sau khi bỏ khoảng trắng hai đầu | Kết luận |
|---|---:|---:|---|
| Tiếng Anh | 14,849 s | 12/20 | Loại |
| Tiếng Việt có ví dụ | 22,074 s | 19/20 | Loại |

Không gọi API trả phí. Chưa đo điện, công biên tập hoặc model lớn hơn. Hai cấu hình trên chưa đủ tin cậy để xuất bản. Nếu thử lại, giữ nguyên tập kiểm thử, kiểm riêng tên, xưng hô, mã câu, ngôn ngữ đầu ra và phút sửa tay.

### Đối chứng tiếng Anh

[Sintel](https://durian.blender.org/sharing/), © copyright Blender Foundation | durian.blender.org, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), bản 720p dài 888,032 giây có 26 cặp mốc đầu Anh và Việt trùng nhau. Ở ngưỡng VAD 0,5 và 0,2, nhận dạng mất lần lượt 20,383 và 26,267 giây. Có 12 và 11 cue Anh không giao đoạn ASR nào. Cách phân đoạn và lược lời có thể khác, nên tỷ lệ này chỉ dùng chọn chỗ nghe lại. Khi dịch thẳng từ SRT Anh, Qwen mất 22,432 giây, đủ ID nhưng thừa hai dòng, sót chữ Hán và bất nhất tên. Loại lô này. Mẫu ít thoại không đại diện cho tốc độ xử lý anime Nhật.

## So sánh căn giờ trên cùng âm thanh

Chọn 467 cue ASR trong vùng 5–1.430 giây, dài tối đa 10 giây. Dùng cùng FLAC 1.440 giây để so [FFsubsync 0.5.1](https://github.com/smacke/ffsubsync/tree/0.5.1) với [ALASS 2.0.0](https://github.com/kaegi/alass/tree/v2.0.0). Chủ động làm lệch bản gốc và đếm cue có **cả đầu lẫn cuối** cách mốc ASR gốc tối đa 300 ms sau xử lý. Ngưỡng dùng cho phép thử phục hồi sai lệch nhân tạo. Chưa đo độ khớp với lời thật.

| Ca thử | Ban đầu đạt | FFsubsync đạt | ALASS đạt | Giây FF / ALASS | RSS MiB FF / ALASS |
|---|---:|---:|---:|---:|---:|
| Đã khớp | 467 | 467 | 467 | 8,50 / 4,89 | 103,2 / 228,8 |
| Sớm 3 s | 0 | 467 | 467 | 4,31 / 4,34 | 99,8 / 226,4 |
| Muộn 3 s | 0 | 467 | 467 | 4,14 / 4,05 | 103,6 / 226,0 |
| Trôi 0,3% | 19 | 73 | 282 | 5,35 / 4,59 | 103,8 / 226,6 |
| Chậm 5 s từ phút 12 | 253 | 214 | 467 | 4,25 / 5,79 | 103,6 / 226,1 |
| Trôi 0,3%, dò FPS | 19 | 145 | 339 | 4,88 / 5,59 | 111,0 / 226,1 |

FFsubsync dùng WebRTC VAD, ALASS dùng penalty 7. Khóa sửa FPS trừ hàng dò FPS. Đo thời gian từng tiến trình, không tính bước chuẩn bị âm thanh hay ASR. RSS lấy mẫu cây tiến trình mỗi 25 ms có thể trùng trang hoặc hụt đỉnh. Bản FFsubsync chạy trực tiếp trên WebM ở thử nghiệm khác có chi phí giải mã khác.

**Vì sao vẫn cần người kiểm?** Hai công cụ làm dịch cả bản đã khớp lần lượt 140 và 170 ms. Khi đưa nhầm 12 cue của Morevna, mức thay đổi tối đa là 20,01 và 921,15 giây. Đây là độ dịch chuyển trên dữ liệu sai nguồn. Không có đáp án thời gian đúng giữa hai phim. Với ca cắt, FFsubsync làm giảm số cue đạt từ 253 xuống 214. Chỉ thử bù đều sau khi kiểm tra nhiều cảnh. Nếu mức lệch thay đổi giữa tập, đổi bản dựng hoặc chỉnh riêng các đoạn rồi duyệt lại.

Trước khi xem xét tích hợp, cần nhiều tập có bản chuẩn độc lập, ca đã khớp và sai tập, đối chứng OP lặp và cảnh ít thoại, số cue bị sửa xấu đi, thời gian sửa tay, chi phí và rà giấy phép. Thử nghiệm này không cấp quyền tự ghi đè phụ đề.
