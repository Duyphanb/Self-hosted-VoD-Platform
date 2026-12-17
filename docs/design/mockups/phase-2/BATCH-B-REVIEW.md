# Yuumé Batch B · Revision 2

Owner đã nghiệm thu artifact cuối R5a-2 ngày 15/12/2026, gồm 7/7 màn Revision 2, các delta Batch A và F01/F02. Diff nằm trên `docs/304-mockups-batch-b`, ở base `a3d52e74db3aa8d5af6ce791ac34fcbe13620661` (#348), sau #337, #345 và #347. Gói giữ ảnh Revision 1, Revision 2 và 10 ảnh riêng của F01/F02.

Mở [mục lục](index.html), [gói ảnh trước và sau theo màn](batch-b-review.html) hoặc [sổ nghiệm thu](APPROVALS.md). Demo dùng fixture cục bộ và các trang HTML có JavaScript. Có thể mở thẳng bằng Chrome và chọn trạng thái qua thanh vàng.

## Hai chỉnh sửa cuối

| Delta | Thay đổi | Ảnh đối chiếu |
|---|---|---|
| F01 | [Rating chung](batch-b/rating.js) và [CSS](batch-b/rating.css) cho M4-A, M4-B, M5, M8. Hướng dẫn dấu phẩy/chấm, nhóm Chấm nhanh và nhận xét theo điểm nháp. Giữ nghiệp vụ lưu, retry và xóa | [M4-A](png/r5a2-final/f01-rating-m4a-1440x900.png), [M4-B](png/r5a2-final/f01-rating-m4b-1440x900.png), [M5](png/r5a2-final/f01-rating-m5-1440x900.png), [M8](png/r5a2-final/f01-rating-m8-1440x900.png) |
| F02 | [Điều hướng vào M7](batch-b/watch-entry.js) và [fixture](batch-b/data.js) dùng các lớp thumbnail của danh sách đã duyệt. Tập có duration hợp lệ hiện thời lượng, tiến độ tính theo điểm lưu với giá trị giới hạn 0–100%, trạng thái hoàn thành có dấu ✓ | [M7 desktop](png/r5a2-final/f02-m7-tu-batch-b-1440x900.png), [M7 hẹp](png/r5a2-final/f02-m7-tu-batch-b-390x844.png), [Nhãn 6.5](png/r5a2-final/f02-m7-nhan-6-5-1440x900.png) |

[Ảnh hai delta đã nghiệm thu](batch-b-review.html#xac-nhan-cuoi) liên kết ảnh mới. Giữ 89 PNG Revision 2 và 72 PNG Revision 1. Chỉ bổ sung ảnh ở các trạng thái Rating và các đường vào M7 bị ảnh hưởng.

### Kiểm chứng F01/F02

| Hạng mục | Kết quả |
|---|---|
| Chrome 159.0.8154.58 offline | 134 assertion và 45 lượt kiểm tra bố cục. Áp dụng cho viewport 320×800, 390×844, 1024×768, 1280×800, 1440×900 và 1920×1080. Kiểm tra chữ 200% ở chiều rộng 320, 390 và 1280. Ghi nhận 0 yêu cầu HTTP(S) và 0 lỗi JavaScript |
| F01 · Rating | Cả bốn điểm vào, 10 lựa chọn nhanh, 6 nhận xét, điểm lẻ và lỗi nhập. Enter, Space, Tab, Esc, thử lưu lại, hủy, xóa và trả focus. Nếu thao tác xóa gỡ thẻ M8 đang mở, focus trở về tab Đã đánh giá. M8 đồng bộ thẻ và M10 giữ 10 mức thống kê |
| F02 · Danh sách tập M7 | Liên kết từ M1, M4-B và M8 mở đúng tập. Kiểm tra các thumbnail đã xem, đang xem, chưa xem, chưa phát được và không rõ thời lượng, đổi tập bằng phím, focus, tập kế ẩn, phim lẻ, nhãn 6.5 và trạng thái ẩn franchise. Regression M7 mở trực tiếp và M10 đạt |
| Accessibility | 10 lượt axe A/AA tại 320 và 1440 trên dialog Rating và danh sách tập đã sửa, 0 vi phạm |
| Gói ảnh và tài liệu | 10 PNG mới theo hai delta. 89 PNG Revision 2 và 72 PNG Revision 1 giữ nguyên. Kiểm 230 liên kết HTML tĩnh, mở gallery qua index ở 320/1440, kiểm kích thước PNG, cú pháp JavaScript, 6/6 test liên kết tài liệu và `git diff --check` |

Review độc lập trên diff F01/F02 bằng agent và model khác đã kiểm lại bản sửa cho một finding P3. Khi tập chưa xem xong và chưa rõ thời lượng, M7 giữ mốc xem tiếp và vô hiệu hóa thanh tua. Khi mốc lưu bằng hoặc vượt thời lượng hợp lệ, M7 bắt đầu từ 0 và thanh tiến độ thumbnail dừng ở 100%. Các trường hợp biên đã chạy lại trên Chrome offline. Không còn finding mở trong phạm vi hai delta.

## Quyết định, file và kiểm tra

| Quyết định ngày 15/12 | Mockup và thành phần | Cách kiểm tra |
|---|---|---|
| M1-01/02, M2-05 · Hero 4 giây, kích thước cân bằng và CTA đúng trạng thái | [M1](m1-home.html), [M2](m2-home-new.html), [home.js](batch-b/home.js) và [CSS](batch-b/batch-b.css) | Hẹn giờ Chrome, Pause/Play, trước/sau, hover/focus, trang ẩn, chế độ giảm chuyển động, một banner, CTA phim và tập |
| M1-03/04 · Đang xem RESUME/NEXT_EPISODE, menu và một hàng ngang | [Home chung](batch-b/home.js), [carousel chung](batch-b/common.js) | Link poster/tên và menu riêng. Ẩn thẻ vẫn giữ điểm vào Detail, thử lại riêng theo hàng, cuộn khi số thẻ lớn, thử bằng phím |
| M1-05/06, M2-01–04 · Collection đủ ngưỡng, seed, first availability, Explore và fallback | [Home chung](batch-b/home.js), [tab cập nhật](batch-b-review.html#m1), [nhóm hợp lệ trước](batch-b-review.html#m1), [bộ sưu tập mẫu](batch-b-review.html#m1) | Ngưỡng 4, ghim 0–3, tab chỉ mở nội dung đã chọn, ba nhãn và +N, Explore mở cùng Browse. RATED mặc định khớp lượt xem 2/8, fixture NEXT_PART riêng hoàn thành tập cuối. WATCHED minh họa snapshot không có điểm visible từ 8,0 và có mốc hoàn thành hợp lệ cho Cửa Sổ Mùa Đông |
| M3-01/02/03 · Bốn nhóm, dropdown multi-select, Apply, AND/OR, required Anime | [M3](m3-browse.html) và [browse.js](batch-b/browse.js) | Tìm genre, draft không đổi kết quả, Apply/chip/reset đưa về trang đầu, focus kết quả và Back/Forward |
| M3-04/05 · Một nhóm năm, progress/tracking/rating tách riêng, năm sort mặc định vào kho | [Khoảng năm](batch-b-review.html#m3), [Bộ lọc cá nhân](batch-b-review.html#m3) | Range hợp lệ và sai, NONE/unrated, null cuối ở hai chiều, Sắp có nằm ngoài tiến độ. Sort trên toàn fixture trước phân trang |
| M3-06/07/08 · Grid 2:3, 24 thẻ, phân trang số và Search mặc định relevance | [M3 nhiều trang](batch-b-review.html#m3), [chung pagination](batch-b/common.js), [Search](m3-browse.html#q=H%C3%A0nh%20Tr%C3%ACnh), [gợi ý](batch-b/search-entry.js) | Sáu cột ở 1440, tổng/phạm vi, ellipsis và trang cuối. Suggestion mở Detail, Enter mở Search, sort giữ keyword trong fragment |
| M4B-01/02/06, M5-01 · Hero compact, synopsis đầu trang, rail phần phim, thứ tự khu vực | [M4-B](m4b-title-series.html), [M5 có franchise](batch-b-review.html#m5), [title.js](batch-b/title.js) | Xem thêm, anchor có đích, current part, movie có/không franchise, mở đúng phần không phát |
| M4B-03/04/05 · Lưới tập lớn, click thumbnail/tên, progress và số tập phân biệt | [Grid tập](m4b-title-series.html#danh-sach-tap), [tập kế ẩn](batch-b-review.html#m4-b), [M7 handoff](batch-b/watch-entry.js) | 3 cột, 16:9, viền hồng/✓, số xem được/dự kiến/completed/đã công bố, synopsis tách link phát. Tập thiếu hoặc ẩn không gây nhảy qua |
| M4-A · 10 mức chọn nhanh và nhập điểm thập phân | [M4-A](m4-title-controls.html#s4), [M8](m8-library.html#tab=rated), [Rating chung](batch-b/rating.js) và [CSS](batch-b/rating.css) | Chọn chỉ đổi bản nháp, 8,4/8.4/1/10/8.70 hợp lệ, 8.55/0/10.1/NaN/Infinity sai. Enter, Esc, focus, xóa và lỗi lưu/thử lại |
| M5-02 · Đặt lại tiến độ, xóa lịch sử đúng phạm vi | [M5 reset](batch-b-review.html#m5), [lỗi xóa](batch-b-review.html#m5) | Xác nhận, lỗi/thử lại, CTA xem từ đầu sau reset, không tự phát. M8 giữ ba phạm vi lịch sử |
| M6-01/02/03 · Hero compact, một Grid, hai sort, vai trò và vị trí xem | [M6](m6-franchise.html), [phát hành](batch-b-review.html#m6), [franchise.js](batch-b/franchise.js) | Hai thứ tự, năm thiếu cuối, số trên poster giữ nguyên, sáu nhãn vai trò như M13, link Detail |
| M9-01/02/03 · Thẻ chữ, menu, Grid title và CTA thêm phim | [M9](m9-lists.html), [chi tiết](batch-b-review.html#m9), [lists.js](batch-b/lists.js), [list-model.js](batch-b/list-model.js) | Menu đổi tên/xóa/bỏ phim, đúng 24 và total visible, retry cùng danh sách, Browse giữ list context. Quick create rồi tick riêng, lỗi và quota 50/1.000 |
| Delta A và quy tắc link hệ thống | [M0](m0-header.html), [M4-A](m4-title-controls.html), [M7](m7-watch.html), [M8](m8-library.html) và inventory dưới đây | Regression viewer, M10 tile filter, M11 reset, M13 role/preview. B có CSS riêng, Rating và gợi ý được dùng chung |

## Audit ảnh và tên phim

| Khu vực và nguồn | Đích ảnh/tên và action riêng | Xử lý |
|---|---|---|
| Phase 1 Browse và Search · `frontend/src/features/movies/components/MovieCard.tsx`, `MovieListPage.tsx`, `features/search/SearchPage.tsx` | `MovieCard` đặt ảnh, tên và metadata trong một Link đến `/titles/{id}`. Search dùng card đó. `SearchBox.tsx` điều hướng suggestion theo title ID | Audit source. Giữ code hiện hành |
| Phase 1 Continue Watching · `features/progress/components/ContinueWatchingCard.tsx` và `pages/ContinueWatchingPage.tsx` | Một Link đến `/watch/{episodeId}` chứa PosterArt, tên và tiến độ | Audit source. Giữ vì đúng ngữ cảnh Player |
| Phase 1 Title, Watch, admin · `MovieDetailPage.tsx`, `WatchPage.tsx`, `AdminMovieListPage.tsx` | Poster trong Detail là ảnh ngữ cảnh. CTA xem riêng. Tên trong bảng admin mở editor, các action Xem/Sửa/Video/Tập có đích riêng | Audit source. Ảnh trang trí không cần link. Giữ editor và điều hướng admin |
| Phase 1 tài liệu · [UI-BRIEF](../../UI-BRIEF.md) | Các phase mô tả trong tài liệu. Checkout không có thư mục `docs/design/mockups/phase-1/` | Audit phần có source ở trên. Nếu cần chuẩn hóa thêm production sau review, đưa diff đề xuất vào PR UI tương ứng |
| A · M0/M4-A/M7/M8 | Header tìm kiếm dẫn sang M3, Rating dùng chung. M7 link nhóm thumbnail/tên tập đến đúng tập. Poster và tên ở M8 đi Detail, riêng CW đi Player. Menu, điểm và tracking độc lập | Đã sửa mockup. M7 giữ nhãn tập 6.5 trong snapshot A. M8 CW thuộc snapshot A nên mốc resume minh họa có thể khác M1 |
| A · M10/M11/M13 | M10 liên kết filter M8, M11 là cài đặt, M13 là admin tập. Không có poster điều hướng viewer cần đổi | Kiểm tra regression. Giữ giao diện đã duyệt |
| B · M1/M2/M3, phim tương tự M4-B/M5 | Poster và tên chung một anchor Detail. CW và nhãn tập cập nhật có đích Player. +N mở danh sách tập. Collection mở đúng fixture ID | Đã kiểm tra role và thao tác. Đích collection production chờ ADR-021 |
| B · M4-B/M5/M6/M9 | Switcher, franchise card, poster trong danh sách mở Detail. Thumbnail và tên tập playable mở M7. Synopsis và menu là control riêng | Đã sửa mockup. Tập không video không có link Player. Retry/xóa không nằm trong link thẻ |

## Bàn giao Claude theo PR

R5a-2 hoàn tất phần mockup của #304. Thiết kế R5b (#347) cung cấp hợp đồng catalog và series, R4 (#348) cung cấp hợp đồng Home availability, Batch A (#345) cung cấp thiết kế Player, và R2c (#337) chốt Rating decimal. Triển khai P20a trước khi nối P20b và phối hợp marker với #305. #249 là dependency của series và Auto Next. #306 và #199 sở hữu hợp đồng collection và hình ảnh. Các gate bên dưới cần xử lý trong PR tương ứng, với bằng chứng trên API/DB và Player thật khi áp dụng. Không có dependency build mới.

| PR hoặc dependency | Hợp đồng hiện có và việc cần reconcile |
|---|---|
| #304 · P20a/P20b và Search | Owner 17/12/2026 đã chốt B1 A, B2 A, B3 B. [Browse](../../../architecture/adr/ADR-013.md#d15-browse-filters) bổ sung 5 sort Viewer và giữ mặc định API cũ. [Search](../../../architecture/adr/ADR-015.md#d9-results-filters-and-paging) đã có bộ lọc và sort M3, giữ relevance, fallback và Suggestions. [P20b](../../UI-BRIEF.md#m3-browse-and-search) dùng một UI 24 thẻ, giữ sort URL tường minh. P20a đã triển khai trong [#362](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/362). [Kiểm thử Search backend](../../../testing/BROWSE.md#m3-search-backend). P20b còn chờ triển khai. |
| #305 · P24a/P24b | [ADR-015 D19/D20](../../../architecture/adr/ADR-015.md#d20-first-availability-and-the-home-availability-read) đã mô tả `episodeId` và `displayLabel` cho tối đa ba tập. Dùng đúng ID trong Player, kiểm quyền và playability khi mở. +N chỉ đi Detail. LAUNCH/LEGACY, re-encode và metadata edit tuân theo marker hiện có. Phối hợp dữ liệu kho của P20a |
| #306 · ADR-021, #199 · ADR-020 | Hai ADR chưa có tại base. Claude chốt route collection và quyền, giới hạn/banner, thứ tự, tạm dừng Hero 4s và ngân sách. Bản offline dùng mục chi tiết collection ngay trong template Home có ID cố định. Hình CSS là minh họa. Ảnh thật, variant, fallback, cache và serving xác thực theo ADR-020 |
| P04/P05 · R2c #337 | [ADR-022 D9/D12/D13](../../../architecture/adr/ADR-022.md#d9-personal-ratings) giữ decimal, BigDecimal, validation và ownership. Đối chiếu Backlog 8.7, UI Brief và acceptance với F01 chọn nhanh/nhập trực tiếp và nhận xét theo điểm nháp. Giữ payload/API/schema, ownership, validation và 10 nhóm thống kê |
| #304 · P21/S4 và #249 | [ADR-013 D16/D17](../../../architecture/adr/ADR-013.md#d16-series-navigation-and-expected-episode-count), [ADR-018 D9/D10](../../../architecture/adr/ADR-018.md#d9-switching-episodes-and-the-one-shot-start-t7). Dùng expected/playable/count đã mô tả, synopsis từ `EpisodeDetail` theo yêu cầu, không thêm vào `EpisodeSummary`. F02 dùng duration và tiến độ theo từng tập, cần nguồn duration hợp lệ và ADR-020 cho ảnh thật. Giữ check successor, start grant, hotkeys, chất lượng, buffer và Auto Next qua #249 |
| #301 · M5/M8 | [ADR-022 D6](../../../architecture/adr/ADR-022.md#d6-history-deletion-and-restart) giữ hai thao tác với phạm vi đã duyệt. Chuỗi “Đặt lại tiến độ” thay nhãn cũ, không đổi API |
| #331 · P-CL1/P-CL2 | [ADR-022 D16](../../../architecture/adr/ADR-022.md#d16-personal-custom-lists) giữ quota và count visible riêng, idempotency và private. Kiểm size 24 phía consumer; flow thêm đi Browse, sau đó Title và checkbox. Không cần endpoint picker hay bulk |
| Phase 1 · #200 | Audit dùng checkout đang làm. Bất kỳ việc đổi route/click target production ngoài #348 cần scope trong PR UI tương ứng. Giữ production Phase 1 hiện tại |

## Acceptance Checklist của Revision 2 trước F01/F02

Kiểm tra trên Chrome 159.0.8154.58 và Playwright có sẵn trong checkout. Ma trận render gồm 319 lượt kiểm tra bố cục và 51 lượt axe A/AA. Viewport gốc `320×800`, `390×844`, `1024×768`, `1280×800`, `1440×900` và `1920×1080`. Kiểm tra chữ 200% ở 320/390/1280, bố cục khi mở dialog/menu và các lỗi nhận ra trong review. Chụp 89 PNG Revision 2 và giữ 72 PNG Revision 1. Trong các lượt mở offline, bộ đếm ghi 0 yêu cầu HTTP(S).

| Phần checklist | Phạm vi đã chạy | Kết quả |
|---|---|---|
| A · Scope, base, mapping | `git status --short --branch`, `git rev-parse HEAD`. Kiểm tra diff bao phủ mockup, ảnh và tài liệu duyệt. Audit nguồn Phase 1 và bảng bàn giao Claude ở trên | PASS |
| B · M1/M2 | Chrome với đồng hồ điều khiển cho mốc 4 giây, focus/hover/ẩn tab/reduced motion và pause giữ nguyên. Điều hướng thumbnail, menu CW, retry, rail, pin threshold, seed và tab/Explore. Fixture minh họa D20 | PASS prototype. Ghi marker, thời điểm và kết quả lọc server thuộc P24a/P24b |
| C · M3 | Dropdown, AND/OR, Anime bắt buộc, draft/Apply/chip, năm hợp lệ/sai, NONE/unrated, Sắp có, sort toàn fixture, 24 thẻ, trang số, Back/Forward/reload, M0 suggestion và Search giữ keyword | PASS prototype. P20a dùng mốc V18. Backend Search hỗ trợ sort/filter. UI chờ P20b |
| D · M4-B/M5/M6 | Hero compact, synopsis thu gọn, rail phần, Grid tập và tiến độ, link tập/playable, ẩn tập và ẩn franchise qua M7, 3 CTA movie, hai xác nhận và retry, Grid franchise và thứ tự/năm/vai trò | PASS prototype |
| E · Rating và Batch A | Preset, Enter/Esc/Tab, focus return, giá trị biên hợp lệ/sai, retry và xóa. M0 và M7 link mới, M8 Phim của tôi/Đã đánh giá/History, M10 filter, M11 reset, M13 role/preview | PASS prototype. Player chỉ có fixture trạng thái; media controls thật thuộc #249 |
| F · M9 | Menu đổi tên/xóa/bỏ phim, 24/thẻ trang và số visible, CTA Browse giữ list context, checkbox độc lập, quick create, retry/uncertain refresh/quota và Back giữa M8/M9 | PASS prototype. DB quota, idempotency và dữ liệu private thực tế thuộc P-CL1/P-CL2 |
| G · Chất lượng bàn giao | `node r2-check.cjs phase-2 quick`, `matrix`, `capture` trong vùng render cục bộ. So gate/role/route và reflow. `python -B deploy/tests/test_doc_links.py`, kiểm PNG/liên kết/syntax JS và `git diff --check` trên worktree | PASS. Review độc lập bằng agent và model khác đã xác nhận các bản sửa trên diff cuối. Đã mở gallery ở 320/1440, kiểm tra 348 đường dẫn và không còn finding P1/P2/P3 trong phạm vi review |
| H · Production | API, quyền/DB, phát HLS, prefetch, performance/CLS, bảo mật upload, concurrency và screen reader thực tế | NOT RUN · chỉ prototype |

Prototype chạy bằng fixture và ảnh minh họa CSS. Các lần lưu, đặt lại và xóa dùng bộ nhớ của trang đang mở. Link giữ ID và trạng thái kịch bản liên quan khi chuyển trang. Danh sách do người thử mới tạo và các thay đổi nhập tay có thể trở về fixture gốc khi tải lại trang. Bằng chứng HLS thật, API/DB authorization, concurrency, SSRF/upload security, cache, hiệu năng, CLS và screen reader thuộc các PR production. Follow/Notification, community rating, Top Rated nội bộ, Smart Lists và chức năng xã hội vẫn theo quyết định hoãn.

## Delta ngày 17/12/2026

Owner đã nghiệm thu Visual Refinement của M4-B, M5, M6 và M7 ngày 17/12/2026.
Xem [biên bản](APPROVALS.md) để phân biệt nghiệm thu giao diện với trạng thái tích hợp.

[Quyết định](../../OWNER-UI-REFINEMENT-2026-12-17.md) áp dụng cho M4-B/M5 và M7 A2.
Đối chiếu hero, rail 2:3, grid 16:9, Admin thu gọn, F01, F02, focus khi kết thúc và khi trình duyệt chặn phát.
Kiểm ở 320, 390, 1280, 1440 và 1920 px, cả theater, forced colors và hai trình duyệt.
Số liệu kiểm tra Revision 2 không chứng minh bản mới. M6 giữ hai thứ tự. Shelf tương tự trong mockup chỉ để duyệt UX-3.

### Bổ sung M4-B/M5 · 17/12

Kiểm tra poster và cột thông tin, rail 10 phần có tên dài, breadcrumb Anime giữ trạng thái, menu ba chấm,
Tab và Escape qua từng xác nhận, rating và danh sách riêng. Dùng năm kích thước ở trên. M7 A2 giữ nguyên.
