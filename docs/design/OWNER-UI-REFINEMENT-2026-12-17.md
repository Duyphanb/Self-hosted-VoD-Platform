# Owner UI Refinement · 17/12/2026 · S4/P21

## Kết luận sau Owner Review

Bản ghi này lưu quyết định thiết kế. [Backlog](../requirements/BACKLOG.md) quản lý phạm vi và phụ thuộc.
Các phương án chưa chốt ở bản ghi lịch sử bên dưới đã được giải quyết theo các mục sau.

- **Đã duyệt cho S4.** Áp dụng ngay bố cục hai cột của Detail bằng dữ liệu hiện có. Chỉ hiển thị trường có dữ liệu. Giữ credits thật, không có sidebar rỗng, tab giả, hành động chưa hoạt động hoặc dữ liệu minh họa trong sản phẩm. Giữ placeholder hình ảnh đã duyệt đến #303. M5 dùng chung hero, không có grid hoặc tiến độ theo số tập. Tracking, danh sách riêng, rating và xem độc lập trong hero. Hai xác nhận đặt lại và xóa lịch sử vẫn khác phạm vi. Khối quản trị chỉ cho admin, thu gọn mặc định.
- **Đã chọn A2 cho M7.** Một nút chữ hồng trong vùng tiêu đề khi có tập kế. Tên tập nổi bật trước tên phim liên kết Detail. Không có hàng điều hướng riêng. Giữ liên kết Tập trước gọn trong sidebar khi hợp lệ. Liên kết chọn tập và Tập trước mở tạm dừng. Chỉ nút tiếp theo được kiểm tra lại và cấp quyền phát một lần theo ADR-018 D9. Mobile đặt danh sách trước mô tả. Giữ F01, F02, theater, fullscreen, focus, một video và tối đa một Hls. Giữ mặc định native của P15. Không chọn B, không sửa hợp đồng phát.
- **Đã triển khai trong diff S4.** M4-B/M5, rail poster, progress hồng theo token và M7 A2 dùng dữ liệu hiện có. Owner Accepted ngày 17/12/2026 cho M4-B, M5, M6 và M7. Chưa phát hành. Xem [UI-BRIEF](UI-BRIEF.md) và [biên bản](mockups/phase-2/APPROVALS.md).
- **Planned.** UX-3/RC-1 UI và P22 có phạm vi riêng. **Deferred.** Credits mở rộng và tab đầy đủ sau #246. **Research.** Hạng năm/mùa, URL Browse, grid số tập dài. Các ví dụ AniList là đầu vào thiết kế, chưa là API, schema hay quyết định cấp quyền dùng dữ liệu.

## Owner UI Review bổ sung · 17/12/2026

**Owner đã nghiệm thu bản triển khai S4.** Áp dụng cho M4-B và M5. Giữ M7 A2 và mọi quyết định
phía trên. Không thay đổi schema, API, provider, milestone hoặc dependency.

- Ưu tiên hình ảnh. Poster chính 2:3 rộng khoảng 240–280 px trên desktop rộng, metadata căn theo cùng cột.
  Poster rail 2:3 khoảng 150–180 px, cùng ngôn ngữ hình ảnh với Browse. Giữ tên, thứ tự xem, vai trò và
  phần hiện tại, cuộn ngang bằng bàn phím khi dài. Điều chỉnh theo viewport, giữ reflow ở 320 px và placeholder
  chính thức tới #303. Không lấy hình ảnh ngoài.
- Cụm hành động phương án A có chữ. Ưu tiên một hàng, cho phép xuống dòng. CTA xem màu hồng, trạng thái thật
  kèm dropdown, ＋ Danh sách, ☆ Chấm điểm hoặc điểm cá nhân và nút ba chấm. Giảm viền và padding, giữ vùng
  nhấn, tên truy cập, feedback, focus và phím Escape. Đặt lại tiến độ và xóa lịch sử có xác nhận riêng trong
  menu này. Không đổi ngữ nghĩa của thao tác cá nhân.
- Các phần, Danh sách tập, Ê-kíp và Xem loạt phim dùng điều hướng phụ, chỉ gạch chân khi tương tác, có focus
  rõ ràng. Giữ anchor và giới hạn style cục bộ. Không tạo tab giả.
- Breadcrumb Trang chủ › danh mục › tựa phim thay nút quay lại. Dùng route Browse và query đã áp dụng nếu có,
  giữ ngữ cảnh danh sách riêng. Với deep link dùng Phim lẻ, Phim bộ hoặc Duyệt phim tùy dữ liệu.
  Chỉ ghi Anime khi có ngữ cảnh Anime. Không phụ thuộc lịch sử trình duyệt.
- **Planned cho UX-3/RC-1 UI.** Ưu tiên poster lớn cho phim tương tự và giữ tên bắt buộc bên dưới.
  Poster và tên mở đúng Detail. Chưa đưa shelf vào S4.

## Nghiệm thu Visual Refinement · 17/12/2026

Owner Accepted xác nhận giao diện trên bản vá `5902e824d57a980738e036e33e3d6b1a7c569c099949a51f8272c09dcee7af31`.
PR Open chỉ trạng thái đã mở yêu cầu tích hợp, kể cả Draft. Chỉ ghi Merged khi GitHub xác nhận đã hợp nhất.
Ngày 17/12/2026 ghi nhận **PR Open** tại Draft PR [#365](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/365) cho #304. Chưa ghi nhận Merged tại thời điểm nghiệm thu.
Giữ mặc định native đến khi hoàn thành kiểm tra thủ công ADR-018.

Vị trí mô tả dưới Watch trên desktop, chiều cao header mobile và đánh giá ảnh thật sau #303 là các điểm
có thể tinh chỉnh sau S4. Owner chấp nhận [chi phí tải danh sách tập](../testing/SERIES.md#episode-list-performance)
cho nhu cầu dự kiến dưới 100 tập. Không đặt trần số tập.

## Bản ghi lịch sử tại checkpoint vòng 9

Giữ nguyên nội dung để tra cứu nguồn và các phương án đã cân nhắc. Trạng thái tại thời điểm đó được thay thế bởi kết luận trên. Các dòng về điều phối là lịch sử, không thay đổi quy trình dự án.

## Owner UI Refinement Decision Log · 17/12/2026

Bản ghi phục vụ Owner Review. Phần cuối chép nguyên các quyết định và yêu cầu nghiên cứu của Owner để bảo toàn cả câu chữ lẫn ví dụ. Các thay đổi đề xuất chưa được áp dụng vào Git. Không thay thế hợp đồng đang có hiệu lực.

## Trạng thái và phân công

| Nhóm | Trạng thái tại checkpoint | Việc tiếp theo khi được duyệt |
|---|---|---|
| 8.12 và 8.39 · S4/P21 #304 | Đã triển khai local và review vòng 9. Chưa phát hành. | Giữ hành vi franchise, hai thứ tự, role, quyền xem, CTA, số tập, progress, MOVIE và điều hướng thủ công. |
| M4-B và M5 · Detail V2 | Owner duyệt hướng tinh chỉnh. Grid, mở tóm tắt theo yêu cầu và các loại số đếm đã có. Chưa nghiệm thu giao diện mới. | Thu gọn hero và quản trị theo quyền, giảm khung, dùng token hồng–đen, thanh phần 5–6 px và tập 3–4 px. Grid ba cột desktop, reflow, trạng thái bằng chữ/dấu tích. Chỉ dùng credits đã có. Thumbnail thật chờ #303, không lấy ảnh nhà cung cấp. |
| M7 F02 | V2 được duyệt. Sidebar, theater, responsive, trạng thái, chọn trực tiếp, end card và chuyển thủ công đã có local. Revision 3 là đề xuất có điểm chờ chốt. | Hàng ngang có thumbnail, giữ chiều cao và cuộn riêng, viền/nền hồng nhẹ, nhãn hiện tại và progress hồng. Đặt tên tập ngay dưới player, sau đó tên phim liên kết Detail. Giữ P15, kiểm tra lại keyboard, fullscreen và HLS. |
| 8.13 · UX-3/RC-1 UI #305 | Backend #359 đã có. UI planned sau S4. | Hiện tên dưới mỗi poster, hai điểm nhấn mở cùng title. Giữ lý do dạng chữ, quyền xem và quy tắc ADR-015 D12. Không thêm shelf vào S4. |
| Sau #246 | Deferred theo OUT_OF_SCOPE §metadata và BACKLOG mục follow-up. | Thiết kế riêng sidebar, tab, character, voice actor, staff và studio. Không mở rộng import từng title của #246, không thêm Relations. |
| MU.9 và MU.10 | Điểm tham chiếu và hàng Home đã có trong kế hoạch. Hạng năm/mùa và lọc Browse là yêu cầu mở rộng chờ nghiên cứu. | Chốt quyền, nguồn, phạm vi và đối chiếu title/season trong ADR-014 trước. Chỉ đề nghị mở rộng Browse sau khi xác định được dữ liệu và semantics. |
| P22 #304 · 8.28 | Planned sau S4 | Auto Next 3 giây theo ADR-018 D10. Không gộp vào thao tác chuyển thủ công. |
| Nghiên cứu dài hạn | Deferred | Grid số tập cho series dài. Chỉ đánh giá khi có dữ liệu usability và nhu cầu, giữ danh sách chi tiết trong S4. |

## Quyết định cần chốt trước khi sửa

1. **M7.** BACKLOG 8.12 yêu cầu tập trước, tập sau và một lần phát khi nhấn “Tập tiếp theo”. ADR-018 dòng 132, D9 và bảng nghiệm thu dòng 490 yêu cầu nút bên dưới khi có successor. M7 dòng 462 đặt Tab qua control bar, tên phim, nút tiếp rồi danh sách. F02 bổ sung thông tin trong danh sách. F02 không thay thế hành động này. Bản local đặt nút tiếp cùng khu vực tiêu đề, liên kết trước nằm trong panel khi có tập phù hợp. Không có cặp nút độc lập cần xóa nguyên khối.
   - **Khuyến nghị A.** Bỏ cảm giác có hàng nút trùng bằng cách đặt một nút tiếp gọn cùng dòng tên phim bên dưới tên tập. Giữ truy cập tập trước trong panel. Tên tập là văn bản, tên phim là liên kết. Không thêm điểm Tab trùng. Giữ end card, một hành động thủ công trong fullscreen và theater. Nếu tên tập trống dùng nhãn tập có sẵn. Không thêm trường API.
   - **B nếu muốn bỏ hẳn nút bên dưới.** Owner cần duyệt thay đổi ADR-018, BACKLOG 8.12, UI-BRIEF và M7/APPROVALS trước. Cần xác định vị trí thay thế luôn truy cập được khi đang phát, trong theater, fullscreen và trên mobile, cùng thứ tự Tab mới. Chỉ giữ end card hoặc link sidebar sẽ làm mất đường chuyển có kiểm tra trước khi hết tập. Link chọn tập thông thường mở ở trạng thái tạm dừng.
   - Cả hai giữ ADR-013 D4/D14/D16 và ADR-018 D9. Chỉ xét tập liền kề trong cùng title, kiểm tra lại ngay trước khi chuyển, không lộ tập ẩn và không bỏ qua tập chưa sẵn sàng. Giữ một video, tối đa một Hls, một lần phát, Back/Forward/reload/deep link/Retry không tự phát. Giữ phục hồi 401, xử lý 404/409, lưu tiến độ theo ADR-011, focus và thao tác khi trình duyệt chặn phát. Chạy lại D14, ma trận lỗi, Chrome, Tab và reflow sau thay đổi.
2. **Detail.** Đề nghị chốt S4 chỉ gồm tinh chỉnh với dữ liệu hiện có. D16 tách số tập hiện có, phát được, dự kiến và số đã xem của người dùng. Mẫu số tiến độ là số phát được. Khi bằng nhau chỉ nói đã xem hết các tập hiện có thể phát. Không suy ra tình trạng phát hành. Không dùng số dự kiến để tạo hàng. Chờ Owner chọn có dời credits hiện có ngay hay cùng đợt metadata.
3. **Tab và Browse.** Phương án nghiên cứu cho Detail dùng query tab trên URL title hiện có, Tổng quan là mặc định. Tiêu đề mục, tab và Xem tất cả dẫn đến cùng trạng thái. Chỉ đổi nội dung cột phải, giữ hero/sidebar. Kiểm thử mở trực tiếp, reload, Back/Forward, focus, tiêu đề trang và reflow. Với Browse, tái sử dụng route Anime, lưu filter và sort trong URL, đặt lại trang khi đổi bộ lọc và phục hồi khi POP. Chuỗi AniList bên dưới là ví dụ do Owner cung cấp. Không coi cú pháp wildcard, mùa, format hoặc SCORE_DESC là hợp đồng hiện hành của Yuumé.
4. **Hạng năm/mùa.** MU.9 chỉ cho một điểm có nguồn, từ snapshot cục bộ, không gọi provider ở viewer. MU.10 là hàng Home cho title đủ điều kiện, chưa cấp quyền hiển thị hạng provider. Cần bằng chứng về quyền lưu/hiển thị, nguồn hạng thật, năm và mùa phát hành, format, tập so sánh, ngưỡng phiếu, đồng hạng, độ phủ, ngày cập nhật, hạn lưu, xử lý thiếu/thu hồi và ánh xạ chính xác. Nếu thiếu bằng chứng thì ẩn. Nếu được phép, ghi rõ hạng thuộc nguồn nào và Browse chỉ có phim trong kho, thứ tự trong kho không biểu thị hạng toàn cầu. Không tạo xếp hạng nội bộ. Chọn nguồn và cách ghi phạm vi trước khi đặc tả API.

## Đề nghị cập nhật tài liệu Git sau khi Owner duyệt

| File trong repo | Nội dung và thẩm quyền |
|---|---|
| docs/design/mockups/phase-2/APPROVALS.md | Ghi ngày, phân biệt Detail được duyệt và M7 chờ chốt A/B. Giữ lịch sử F01/F02. |
| docs/design/mockups/phase-2/BATCH-B-REVIEW.md, m4b-title-series.html, m5-title-variants.html, m7-watch.html cùng thư mục | Ghi delta và cập nhật mockup được chọn, ảnh và checklist keyboard, responsive, trạng thái. Giữ nguyên bằng chứng Revision 2. |
| docs/design/UI-BRIEF.md | Hero, token, độ dày thanh tiến độ, quy tắc đếm, focus, reflow, CTA và liên kết poster/tên. |
| docs/requirements/BACKLOG.md | 8.12/8.39 S4, 8.13 UX-3, 8.28 P22. Mở rộng mục sau #246 và MU.9/MU.10 với AC hạng và Browse. Ghi grid dài dưới nghiên cứu, chưa xếp sprint. |
| docs/requirements/OUT_OF_SCOPE.md | Liên kết yêu cầu sau #246 ở dòng 120, giữ ranh giới provider, điểm cá nhân và cấm aggregate. Không tự đưa vào MVP. |
| docs/requirements/PROJECTPLAN.md | Chỉ bổ sung phụ thuộc, mốc Metadata and Upload khi được xếp lịch. Không tạo roadmap khác. |
| docs/architecture/adr/ADR-018.md | Chỉ sửa khi chọn B hoặc đổi hành vi, kèm AC và test. ADR-011/013 giữ nguyên nếu chỉ đổi trình bày. |
| docs/architecture/adr/ADR-014.md | Chưa có ở base. Bổ sung gates tại thời điểm soạn ADR theo #245/#246. Đánh giá ADR-015, API-CONTRACT.yaml, ERD và SECURITY khi có đề xuất thay đổi Browse hoặc dữ liệu, chưa sửa ở checkpoint. |
| docs/INDEX.md | Thêm liên kết khi các quyết định đã được lưu vào nguồn chuẩn. |

**Kiểm kê điều phối.** docs/reports/ENGINEERING-REVIEW-NOTES.md và master plan trong reports là tài liệu lưu trữ. Không dùng để sửa hợp đồng. Không thấy registry nghiên cứu hoặc roadmap Git riêng trong cây tài liệu. CODEX_TASK_QUEUE.md, CODEX_SPRINT8_ROADMAP.md và CODEX_SPRINT8_HANDOFF.md hiện là tài liệu điều phối local tại checkout chính, không có trong Git của worktree này. Sau khi duyệt và lưu Git, đề nghị Session 00 dẫn về các mục tương ứng trong ba file đó, đánh dấu S4 chờ Owner, P22 sau S4, RC-1 UI riêng và các mục metadata deferred. Chưa gửi thông báo hoặc cập nhật các file đó.

## Nguyên văn Owner · mục 2–5

## 2. Ghi nhận Owner UI Refinement — Detail Page

Owner duyệt các hướng sau:

- Compact Hero theo Detail V2.
- Giảm đường viền và card lớn không cần thiết.
- Giữ nhận diện hồng–đen và design tokens chung.
- Thanh tiến độ phần phim màu hồng mỏng, khoảng 5–6 px.
- Phân biệt số tập đã xem, số tập phát được, số tập hiện có và số tập dự kiến.
- Không đánh đồng xem hết các tập phát được với hoàn thành toàn bộ anime.
- Tiến độ từng tập màu hồng mỏng khoảng 3–4 px sát đáy thumbnail.
- Tập hoàn thành có dấu tích; tập đang xem dở có thanh tiến độ; tập chưa khả dụng có trạng thái riêng.
- Thu gọn khối quản trị, chỉ hiện với tài khoản có quyền.
- Detail Page sử dụng Episode Grid thumbnail; giữ ba cột desktop và responsive.
- Synopsis tập thu gọn mặc định để tránh spoil.
- Phim tương tự bắt buộc hiển thị tên phim bên dưới poster. Poster và tên dẫn đến Detail của đúng title. Thực hiện theo UX-3/RC-1 UI, không tự kéo vào S4 nếu ngoài scope.

## 3. Detail Page mở rộng theo AniList

Owner muốn bố cục metadata tham khảo trực tiếp AniList:

- Giữ poster, tên phim, synopsis và các CTA chính.
- Cột trái chứa metadata và xếp hạng theo năm/mùa.
- Cột phải chứa nội dung chính, Các phần phim, Danh sách tập, Nhân vật & diễn viên, Đội ngũ sản xuất và Phim tương tự.
- Nhân vật và diễn viên lồng tiếng hiển thị theo card đối xứng: ảnh nhân vật bên trái, thông tin ở giữa và ảnh seiyuu bên phải.
- Staff sử dụng card ảnh, tên và vai trò.
- Có các tab Tổng quan, Nhân vật & diễn viên, Đội ngũ sản xuất.
- Khi bấm tab, tiêu đề khu vực hoặc Xem tất cả, chuyển sang component đầy đủ trong cùng trang chi tiết, giữ hero và metadata sidebar.
- Nghiên cứu URL/deep link cho từng tab và hỗ trợ browser Back/Forward như AniList.
- Bỏ khu vực Relations kiểu liên kết manga/light novel; vẫn giữ franchise/Các phần phim của Yuumé.
- Desktop bố cục hai cột, mobile reflow phù hợp.

S4 chỉ cân nhắc bố cục và dữ liệu credits đã có nếu phù hợp contract. Không tự triển khai schema nhân vật, seiyuu, staff, studio hoặc tích hợp provider mới.

Ghi nhận yêu cầu đầy đủ vào metadata follow-up sau #246. Đối chiếu OUT_OF_SCOPE.md vì dự án đã có mục liên quan đến AniList characters, voice actors, staff và studios.

## 4. Xếp hạng anime theo năm và mùa

Owner bổ sung yêu cầu hiển thị hai component xếp hạng giống AniList.

Ví dụ:

★ #95 Đánh giá cao năm 2026

★ #21 Đánh giá cao mùa Thu 2026

Mỗi component chỉ có một dòng nội dung chính, không lặp dòng phụ “Đánh giá cao”.

Khi click component, mở trang Anime Browse/List với bộ lọc và thứ tự sắp xếp tương ứng được phản ánh trong URL.

Tham khảo hành vi URL của AniList:

- Theo năm: `sort=SCORE_DESC&format=TV&year=2026%25`
- Theo mùa: `sort=SCORE_DESC&format=TV&year=2026%25&season=FALL`

Yuumé nên tái sử dụng Browse thay vì xây dựng trang riêng cho từng bảng xếp hạng.

Yêu cầu nghiên cứu:

- Bộ lọc năm phát hành, mùa phát hành, định dạng anime.
- Sắp xếp theo external reference score.
- URL có thể bookmark, chia sẻ, hỗ trợ Back/Forward và giữ trạng thái filter.
- Nguồn thứ hạng, phạm vi xếp hạng, điều kiện đủ dữ liệu, provenance, cập nhật và quyền sử dụng theo ADR-014.
- Phân biệt thứ hạng toàn bộ danh mục provider với danh sách phim thực sự có trong kho Yuumé.
- Không tự tính thứ hạng toàn cầu từ catalog cục bộ.
- Không hiển thị dữ liệu hoặc thứ hạng giả.
- Không tạo community rating, aggregate rating hoặc ranking nội bộ.
- Điểm cá nhân 1.0–10.0 vẫn độc lập.

Ghi nhận yêu cầu mở rộng MU.9/MU.10 và ADR-014. Chưa thực hiện trong S4.

## 5. Watch Page — Revision 3

Owner duyệt Watch Page V2, với đề xuất refinement mới nhất như sau:

- Giữ Player + Episode Sidebar mặc định trên desktop.
- Giữ Theater Mode, responsive và các chức năng P15.
- Watch Page sử dụng danh sách tập dạng hàng ngang có thumbnail.
- Sidebar có chiều cao bằng video trên desktop và cuộn độc lập.
- Tập đang chọn có viền/nền hồng nhẹ và nhãn rõ ràng.
- Tiến độ từng tập sử dụng màu hồng nhất quán với Detail Page.
- Bỏ hàng component Tập trước/Tập sau độc lập nằm bên dưới player vì trùng chức năng với sidebar.
- Đưa tên tập đang xem lên ngay dưới player, tiếp theo là tên phim và liên kết về Detail.
- Giữ phương thức chọn tập trực tiếp trong sidebar; trên mobile danh sách tập nằm dưới player.
- Không xóa backend successor, playback contract hoặc manual navigation đã được kiểm chứng.
- Giữ end card với hành động Tập tiếp theo khi video kết thúc.
- Giữ khả năng chuyển tập theo contract trong fullscreen, theater và các trạng thái liên quan.
- Không tự nhảy qua tập hidden/unready; không tự chuyển sang phần phim khác.
- Giữ focus, keyboard navigation, HLS recovery và lifecycle guarantees đã qua review.
- Countdown Auto Next 3 giây vẫn thuộc P22, không triển khai sớm.

Kiểm tra sự phù hợp với ADR-011, ADR-013 D14/D16, ADR-018 và M7 F02. Nếu bỏ component bên dưới player ảnh hưởng AC hoặc frozen contract, trình bày phương án reconciliation trước khi sửa.

Grid số tập compact vẫn là phương án nghiên cứu tương lai cho series dài, không tự mở rộng S4.
