# Sprint 8 mockups, batch A (R5a-1): owner approvals

The owner approves each screen before Codex starts the UI pull request that builds it (Sprint 8 plan v2, sections 6
and 8.2). A screen's pull request may start only when its row says "Approved". An approval covers the revision it
names; a later change needs a new review and a new row date.

On 2026-12-14 the owner approved all seven screens of revision 2 ("Duyệt cuối cả 7 màn mockup Batch A
Revision 2") and asked for three small fixes without a new review round; they are part of the approved
revision: the library demo now selects the filter chip passed as `status` or `view` (the statistics tiles
link with `status`), the watch page states one rule for the quality label, and the end cards fit any frame.

After that approval, review rounds 1 and 2 of PR #338 added to M7 what the frozen contracts already require,
without changing an approved decision: the standalone film layout and its ended state (section 5b, from UI-BRIEF 7
and ADR-018 D10), the full control bar with media controls disabled in every player state (ADR-018 D2), the volume
slider at narrow widths, and a precise quality-label rule. The owner confirmed all four on 2026-12-14 ("Xác nhận cả
bốn phần bổ sung của M7"). The other review fixes are wording or demo behaviour only.

Revision 2 (2026-12-14) applies the owner's delta review of the same day. Screenshots of every screen at
1024×768, 1280×800, 1440×900 and 1920×1080 are in [png/](png/); the other library tabs are captured at 1440×900.
Checked with Chrome: no element overflows or is clipped at 320, 390, 1024, 1280, 1440 and 1920 px, and none with all
text at 200 %.

| Screen | File | Unlocks | Status | Date | Owner decisions recorded |
|---|---|---|---|---|---|
| M0 Header and navigation | [m0-header.html](m0-header.html) | shell changes in P05, P05b | Approved (revision 2) | 2026-12-14 | Option B: "Thư viện" in the header, removed from the account menu; no bell; sticky from 1024 px |
| M4-A Title page controls | [m4-title-controls.html](m4-title-controls.html) | P05 (status and rating controls) | Approved (revision 2) | 2026-12-14 | Option B: three controls "Trạng thái xem", "Điểm của tôi", "Lưu vào danh sách"; no Follow; rating 1.0-10.0 in steps of 0.1 with a slider and direct input |
| M7 Watch page | [m7-watch.html](m7-watch.html) | P15 (#249 control bar), the series episode list | Approved (revision 2 with the review additions) | 2026-12-14 | Detailed episode list with a thumbnail per episode, no grid; buffered ranges and a time tooltip; quality menu kept with the real level; no replay or restart buttons under the video; hotkeys always on while the player has focus |
| M8 My library | [m8-library.html](m8-library.html) | P05 (#301) | Approved (revision 2) | 2026-12-14 | Option B: six tabs with "Phim của tôi"; history deletion scopes per episode, per title and per account |
| M10 Statistics | [m10-stats.html](m10-stats.html) | statistics tab of P05 | Approved (revision 2) | 2026-12-14 | Variant A: rated count, own mean and distribution; estimated duration kept |
| M11 Settings | [m11-settings.html](m11-settings.html) | P05b (#131) | Approved (revision 2) | 2026-12-14 | Option A: sidebar kept; no Follow list; no hotkey switch; "Khôi phục mặc định" |
| M13 Admin bulk episodes and part role | [m13-admin-episodes.html](m13-admin-episodes.html) | P-B1 | Approved (revision 2) | 2026-12-14 | Role labels Chính truyện, Ngoại truyện, Spin-off, Tập/phần đặc biệt, Tóm tắt, Phiên bản khác; label presets; collapsed preview with a full view; no button for films |

## Owner decisions recorded with this batch

| Date | Decision | Effect on the screens |
|---|---|---|
| 2026-12-14 | Follow and in-app notifications are deferred until after the MVP; this reverses Q1 of 2026-12-12 (owner, in their words: "dong y hoan follow") | No bell in M0, no Follow button in M4, no "Đang theo dõi" section in M11; M12 leaves batch B. The event that records when an episode first becomes playable stays, because Home uses it |
| 2026-12-14 | Personal rating stored as `NUMERIC(3,1)` with `BigDecimal`; range and precision are checked before the write, so 8.70 is accepted and 8.55 is rejected | M4 rating dialog, M8 rating column and sort, M10 rating figures |
| 2026-12-14 | The conditional proposals and deferrals of section 5 of the reconciliation report are accepted: "Chưa đặt trạng thái" filter, sort by own rating, inline status and rating editing, history grouped by day, statistics tiles linking to the filtered library, label presets; library search, rating-range filter, history position and list cover art are deferred | M8, M10, M13 |
| 2026-12-14 | Hotkeys are always on and scoped to the player's focus; the watch page focuses the player once on entry | M7, M11 |
| 2026-12-14 | Personal Smart Lists stay a high-priority research candidate for Sprint 9/10; the open RWR questions stay with Claude for research at the right time | None in batch A |
| 2026-12-14 | Pull request grouping of section 8 of the reconciliation report approved: R2c first so P04 is not blocked, R1b by dependency, R4 reduced without ADR-023, R5a-1 once the mockups are complete, R5b as planned | Sequencing only |
| 2026-12-14 | Notes for the M7 implementation, without reopening the mockup review: a control marked `aria-disabled` keeps focus but must really block its action for pointer and keyboard; the ADR-018 amendment (R1b) states the quality-label rule exactly, with its ±2 % tolerance, and separates the conventional label from the real encoded resolution | M7, R1b |

Before the screens' code pull requests start, these contract changes must merge (they are drawn as proposals):

- ADR-022: personal rating 1.0-10.0 in steps of 0.1 (D9, D12, D13), the statistics rating figures confirmed with ten
  ranges (D17), the "Chưa đặt trạng thái" library view and the rating sort (D10), and the server-side sort of
  `GET /me/ratings` for the "Đã đánh giá" tab (PR #337).
- ADR-018: hotkeys always on and scoped to the player's focus, with the player focused on entry and no `hotkeys`
  preference (D3, D6); a quality menu that shows the single real level (D4); buffered ranges, the time tooltip, the
  shortcut help in place of the settings menu and the `0` key (D2, D3).
- UI-BRIEF: section 8.1 for the header (library link in the header, account menu with settings, admin and sign-out
  only, no bell) and section 8.4 for the watch page, which focuses the player once on entry (M0, M7, M8).
- BACKLOG 8.35 and `OUT_OF_SCOPE.md`: Follow and in-app notifications deferred after the MVP (owner, 2026-12-14).
- M13 implementation requires the merged [ADR-013 R5b amendment](../../../architecture/adr/ADR-013.md#d14-implementation-slices).
  P-B1 owns bulk creation and part roles. S4 owns the expected episode count. The M13 revision and its UI decisions
  stay as approved above. The R5b proposal callout in the archived M13 mockup records its state on the approval date.
- The original subtitle menu decision is superseded by [ADR-019 D4](../../../architecture/adr/ADR-019.md#d4-always-on-display-and-accessibility). Keep served episode thumbnails under ADR-020.

## Batch B (R5a-2)

Ngày 15/12/2026, owner đã nghiệm thu 7/7 màn Batch B Revision 2, các delta Batch A và hai chỉnh sửa cuối F01/F02. **Artifact cuối R5a-2 đã được owner nghiệm thu.**
Bản mẫu Revision 2 dùng base `a3d52e74db3aa8d5af6ce791ac34fcbe13620661` (#348).
Ảnh hai chỉnh sửa cuối đã nghiệm thu ở [F01](batch-b-review.html#f01) và [F02](batch-b-review.html#f02).
Mở [gói duyệt Batch B](batch-b-review.html) và [mapping, checklist, contract gates](BATCH-B-REVIEW.md).

| Màn | Quyết định đã chốt ngày 15/12 | Trạng thái artifact |
|---|---|---|
| [M1](m1-home.html) | Hero 4 giây, carousel, menu Đang xem, click nhãn tập và CTA Khám phá | Revision 2 đã nghiệm thu |
| [M2](m2-home-new.html) | Home chung, CTA đúng phim/tập, giữ fallback R1 | Revision 2 đã nghiệm thu |
| [M3](m3-browse.html) | Compact dropdown, năm thống nhất, 5 sort, Grid 24 và Search | Revision 2 đã nghiệm thu |
| [M4-B](m4b-title-series.html) | Hero compact, synopsis, chuyển phần ngang, episode Grid và tiến độ | Đã nghiệm thu (Revision 2 và F01) |
| [M5](m5-title-variants.html) | Cùng bố cục title và thanh phần khi có franchise, Đặt lại tiến độ | Đã nghiệm thu (Revision 2 và F01) |
| [M6](m6-franchise.html) | Một Grid, hai thứ tự trực tiếp, giữ vị trí xem trên poster | Revision 2 đã nghiệm thu |
| [M9](m9-lists.html) | Menu thẻ chữ và Grid phim, CTA thêm dẫn Browse | Revision 2 đã nghiệm thu |

### Các phần cập nhật Batch A

Giữ bản ghi approval ngày 14/12 ở trên. Các delta này có ảnh và demo riêng trong gói duyệt.

| Màn | Delta ngày 15/12 | Trạng thái artifact |
|---|---|---|
| [M0](m0-header.html) | Gợi ý cục bộ và đường vào kết quả M3, giữ nhóm điều hướng đã duyệt | Đã nghiệm thu |
| [M4-A](m4-title-controls.html) | Hộp Điểm của tôi chọn nhanh 1–10 và nhập trực tiếp thay slider | Đã nghiệm thu (gồm F01) |
| [M7](m7-watch.html) | Link thumbnail/tên mở đúng tập, giữ danh sách chi tiết và control bar | Đã nghiệm thu (gồm F02) |
| [M8](m8-library.html) | Dùng chung Rating, link poster/tên, luồng M9 | Đã nghiệm thu (gồm F01) |

Owner đã review đủ bảy màn Revision 1 để chốt các yêu cầu trên. [Ảnh Revision 1](png/batch-b/) được giữ làm mốc đối chiếu.

### Hai chỉnh sửa cuối

| Delta | Phạm vi | Trạng thái |
|---|---|---|
| [F01](batch-b-review.html#f01) | M4-A, M4-B, M5 và M8 dùng chung Rating phương án B với nhận xét điểm nháp, hướng dẫn nhập lẻ và Chấm nhanh | Owner đã nghiệm thu |
| [F02](batch-b-review.html#f02) | M7 khi mở từ Batch B có thời lượng, tiến độ và dấu đã xem trên danh sách tập đã duyệt | Owner đã nghiệm thu |

## 17/12/2026 · Detail V2 và Watch Revision 3

[Owner duyệt](../../OWNER-UI-REFINEMENT-2026-12-17.md) M4-B/M5 hai cột với credits hiện có và M7 A2.
Giữ F01 Rating và F02 danh sách chi tiết, thời lượng, trạng thái. Chỉ tập xem dở có thanh tiến độ.
Owner Accepted ngày 17/12/2026 cho giao diện đã triển khai M4-B, M5, M6 và M7. Nghiệm thu này độc lập với việc mở và merge PR. Revision 2 bên trên là lịch sử.

### 17/12/2026 · Chốt hướng hình ảnh Detail bổ sung

Owner chọn phương án A cho cụm hành động có chữ, poster chính 240–280 px, poster phần 150–180 px,
breadcrumb theo ngữ cảnh và điều hướng phụ gọn. Giữ F01/F02, M7 A2 và placeholder đến #303.
[Phạm vi và trạng thái nghiệm thu](../../OWNER-UI-REFINEMENT-2026-12-17.md). UX-3 ưu tiên poster lớn sau S4.

## 18/12/2026 · Discovery UI #305

Owner chọn **Option A — Cinematic Poster Rail** cho [8.13 và 8.14](../../../requirements/BACKLOG.md#issue-813-similar-titles).
Poster 2:3 và tên bên dưới dùng chung liên kết Detail. Lý do luôn hiện bằng chữ, “Phần tiếp theo” có nhãn riêng.
Khi hàng tràn, đặt nút cuộn cạnh tiêu đề. Tại 1440 px, hướng tới sáu poster trên Home và khoảng bốn trong cột
Detail. Điều chỉnh theo chiều rộng thực tế, giữ reflow của [UI-BRIEF](../../UI-BRIEF.md) và placeholder đến #303.
Quyết định này chọn hướng thiết kế. Nghiệm thu bản triển khai là bước riêng.

### Hướng nghiên cứu sau Sprint 9

Ưu tiên xem xét **Option C — Quick Preview** trong đợt trùng tu UI/UX sau Sprint 9. Bản xem nhanh dự kiến có
backdrop, metadata, synopsis, lý do gợi ý, mở Detail và lưu vào danh sách. Hỗ trợ bàn phím và hộp thoại hoặc
bottom sheet trên mobile, không phụ thuộc hover và không tự phát.

Các đề xuất sau chưa được xếp lịch.

- Discovery có thể bổ sung phim tương tự dưới Watch Page, giải thích gợi ý chi tiết hơn, “Không quan tâm” hoặc
  “Ẩn gợi ý”, cho người xem chọn phim nguồn và gợi ý theo quy tắc từ nhiều phim nguồn.
- Với series, nghiên cứu tránh tiết lộ nội dung qua thumbnail tập và lọc tập chưa xem. Lưới tập gọn cho series
  dài tiếp tục theo [ghi nhận ngày 17/12](../../OWNER-UI-REFINEMENT-2026-12-17.md).

Personal Smart Lists giữ ưu tiên nghiên cứu cao cho Sprint 9/10 đã ghi ngày 14/12. Các đề xuất trên không thay đổi
[phạm vi MVP](../../../requirements/OUT_OF_SCOPE.md), milestone, tiêu chí nghiệm thu, quy tắc một phim nguồn của
[ADR-015 D13](../../../architecture/adr/ADR-015.md#d13-the-personal-row-rc-2-backlog-issue-814)
hay chính sách thumbnail hiện hành của [ADR-020](../../../architecture/adr/ADR-020.md).
