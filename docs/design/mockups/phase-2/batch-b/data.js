"use strict";

const B = (() => {
  const urls = {
    home: "m1-home.html", cold: "m2-home-new.html", browse: "m3-browse.html", series: "m4b-title-series.html",
    movie: "m5-title-variants.html", franchise: "m6-franchise.html", lists: "m9-lists.html",
    watch: "m7-watch.html", library: "m8-library.html"
  };
  const types = { MOVIE: "Phim lẻ", TV_SEASON: "Phim bộ", OVA: "OVA", ONA: "ONA", SPECIAL: "Tập/phần đặc biệt" };
  const statuses = {
    PLANNING: "Dự định xem", WATCHING: "Đang xem", COMPLETED: "Hoàn thành", PAUSED: "Tạm dừng",
    DROPPED: "Đã bỏ", REWATCHING: "Xem lại", NONE: "Chưa đặt trạng thái"
  };
  const progress = { NOT_STARTED: "Chưa bắt đầu", IN_PROGRESS: "Đang xem dở", COMPLETED_AVAILABLE: "Đã xem hết tập hiện có" };
  const roles = { MAIN: "Chính truyện", SIDE_STORY: "Ngoại truyện", SPIN_OFF: "Spin-off", SPECIAL: "Tập/phần đặc biệt", RECAP: "Tóm tắt", ALTERNATIVE: "Phiên bản khác" };
  const titles = [
    { id: "autumn", name: "Hành Trình Mùa Thu", alt: "Aki no Tabiji", type: "TV_SEASON", year: 2025, art: "autumn",
      genres: ["Anime", "Phiêu lưu", "Đời thường"], p: 8, v: 12, f: 2, planned: 28, franchise: 1, role: "MAIN", part: "Phần 1",
      status: "WATCHING", rating: 8.4, progress: "IN_PROGRESS",
      summary: "Khi chuyến tàu cuối mùa dừng ở một thị trấn ven sông, Aki gặp những người đang tìm đường trở về. Tấm bản đồ cũ đưa họ tới những nơi chưa từng xuất hiện trên lịch trình.",
      fullSynopsis: "Khi chuyến tàu cuối mùa dừng ở một thị trấn ven sông, Aki gặp những người đang tìm đường trở về. Tấm bản đồ cũ đưa họ tới những nơi chưa từng xuất hiện trên lịch trình. Tại mỗi ga, người gác ga giữ một lá thư chưa có người nhận. Khi mưa kéo dài và cây cầu qua sông đóng lại, Aki phải chọn giữa việc đi tiếp và quay lại trả lá thư cuối cùng cho người đã để quên nó." },
    { id: "city", name: "Thành Phố Không Ngủ", type: "MOVIE", year: 2023, art: "night", genres: ["Tâm lý", "Bí ẩn"],
      p: 1, status: "PAUSED", progress: "IN_PROGRESS",
      summary: "Một người trực đêm theo dấu những ngọn đèn còn sáng hai bên đường tàu để tìm ra câu chuyện của khu phố trước chuyến cuối cùng." },
    { id: "wind", name: "Những Ngày Có Gió", type: "TV_SEASON", year: 2026, art: "sea", genres: ["Anime", "Đời thường", "Hài"],
      p: 7, v: 8, f: 2, planned: 8, status: "WATCHING", rating: 7.7, progress: "IN_PROGRESS",
      summary: "Hai người bạn mở lại trạm phát thanh ở một thị trấn bên biển. Mỗi buổi phát sóng đem tới một lá thư và một lý do để ở lại thêm một ngày." },
    { id: "autumn2", name: "Hành Trình Mùa Thu: Bên Kia Đèo", type: "TV_SEASON", year: 2026, art: "gold", genres: ["Anime", "Phiêu lưu", "Đời thường"],
      p: 4, v: 5, planned: 10, franchise: 4, role: "MAIN", part: "Phần 2",
      summary: "Chuyến tàu leo qua đèo, nơi mỗi ga nhỏ cất giữ một câu chuyện của mùa trước." },
    { id: "river", name: "Bức Thư Từ Bờ Bên Kia", type: "MOVIE", year: 2026, art: "dawn", genres: ["Tâm lý", "Đời thường"], p: 1, status: "PLANNING" },
    { id: "light", name: "Chuyến Tàu Qua Vùng Sương", type: "TV_SEASON", year: 2024, art: "ice", genres: ["Anime", "Phiêu lưu"], p: 6, v: 6, rating: 8.7, status: "COMPLETED", f: 6, progress: "COMPLETED_AVAILABLE" },
    { id: "street", name: "Con Hẻm Mùa Mưa", type: "MOVIE", year: 2025, art: "rose", genres: ["Anime", "Đời thường"], p: 1, status: "REWATCHING" },
    { id: "hills", name: "Tín Hiệu Từ Đồi Xa", type: "ONA", year: 2026, art: "cloud", genres: ["Phiêu lưu", "Bí ẩn"], p: 0, v: 3, planned: 6,
      summary: "Ba người bạn dựng ăng-ten trên một ngọn đồi để đón một tín hiệu mà cả làng đã quên." },
    { id: "side", name: "Ga Nhỏ Cuối Thung Lũng", type: "OVA", year: 2025, art: "sea", genres: ["Anime", "Đời thường"], p: 1, franchise: 2, role: "SIDE_STORY" },
    { id: "recap", name: "Những Tấm Vé Cũ", type: "SPECIAL", year: 2026, art: "night", genres: ["Anime", "Phiêu lưu"], p: 1, franchise: 3, role: "RECAP" },
    { id: "spin", name: "Người Gác Sân Ga", type: "ONA", year: 2024, art: "ice", genres: ["Anime", "Đời thường"], p: 3, franchise: 5, role: "SPIN_OFF" },
    { id: "special", name: "Chuyến Cuối Năm", type: "SPECIAL", year: 2026, art: "dawn", genres: ["Anime", "Đời thường"], p: 1, franchise: 6, role: "SPECIAL" },
    { id: "alternate", name: "Một Vé Khứ Hồi", type: "MOVIE", year: null, art: "rose", genres: ["Anime", "Phiêu lưu"], p: 1, franchise: 7, role: "ALTERNATIVE" },
    { id: "sky", name: "Một Mảnh Trời Xanh", type: "MOVIE", year: 2024, art: "sea", genres: ["Anime", "Phiêu lưu", "Hài"], p: 1 },
    { id: "harbor", name: "Bên Cảng Lặng", type: "TV_SEASON", year: 2025, art: "night", genres: ["Đời thường", "Tâm lý"], p: 6, f: 2, status: "DROPPED", progress: "IN_PROGRESS" },
    { id: "lantern", name: "Đêm Đèn Giấy", type: "OVA", year: 2022, art: "rose", genres: ["Anime", "Đời thường", "Hài"], p: 2, rating: 7.2 },
    { id: "station", name: "Trạm Mây", type: "ONA", year: 2023, art: "cloud", genres: ["Anime", "Phiêu lưu"], p: 5, f: 5, progress: "COMPLETED_AVAILABLE" },
    { id: "clock", name: "Tháng Năm Đi Ngược", type: "MOVIE", year: 2025, art: "ice", genres: ["Hài", "Bí ẩn"], p: 1, status: "COMPLETED", rating: 7.9, f: 1, progress: "COMPLETED_AVAILABLE" },
    { id: "morning", name: "Buổi Sáng Trên Đỉnh Dốc", type: "MOVIE", year: 2026, art: "gold", genres: ["Đời thường"], p: 1 },
    { id: "window", name: "Cửa Sổ Mùa Đông", type: "TV_SEASON", year: 2021, art: "ice", genres: ["Anime", "Đời thường"], p: 2, v: 2 },
    { id: "cloud", name: "Nơi Đám Mây Dừng Lại", type: "TV_SEASON", year: 2022, art: "cloud", genres: ["Anime", "Phiêu lưu"], p: 6, status: "PLANNING" },
    { id: "market", name: "Chợ Sớm Thứ Bảy", type: "MOVIE", year: 2021, art: "dawn", genres: ["Đời thường", "Hài"], p: 1 },
    { id: "bell", name: "Tiếng Chuông Qua Hẻm", type: "MOVIE", year: 2023, art: "night", genres: ["Bí ẩn"], p: 1, status: "PAUSED" },
    { id: "flowers", name: "Những Bông Hoa Trên Mái Nhà", type: "SPECIAL", year: 2026, art: "gold", genres: ["Anime", "Đời thường"], p: 0, v: 1 }
  ];
  const autumnEpisodes = [
    ["Qua ga cuối", "Aki lỡ chuyến cuối và phải tìm đường theo tấm bản đồ để lại ở sân ga."],
    ["Tấm vé không tên", "Một người gác ga nhận ra nét chữ trên tấm vé cũ."],
    ["Lá đỏ bên sông", "Bên kia bến nước, Aki tìm thấy người đã viết những ghi chú trên bản đồ."],
    ["Đường qua rặng phong", "Cả nhóm đổi lộ trình để tránh cơn mưa đầu mùa."],
    ["Đèn nơi cuối dốc", "Một ngọn đèn dẫn đường về ngôi nhà trên sườn đồi."],
    ["Bưu điện cũ", "Những lá thư chưa gửi hé lộ lộ trình ban đầu của đoàn tàu."],
    ["Vệt nắng sau mưa", "Thị trấn chuẩn bị đón chuyến tàu đầu tiên sau bão."],
    ["Khúc cua cuối mùa", "Một tiếng còi báo hiệu thời điểm phải chọn lại hướng đi."]
  ];
  const windEpisodes = [
    ["Bản tin đầu tiên", "Hai người bạn tìm được một cuộn băng còn nguyên trong trạm."],
    ["Gió qua mái tôn", "Cả thị trấn cùng sửa ăng-ten trước buổi phát sóng tối."],
    ["Giọng nói ngoài khơi", "Một câu chuyện từ hải đăng mở đầu chương trình mới."],
    ["Những lá thư đến muộn"], ["Qua vịnh"], ["Buổi thu cuối"], ["Lối về bên biển"], ["Đài phát trước bình minh"]
  ];
  const archiveTitles = [
    {id:"sao",name:"Biển Sao Lặng",type:"TV_SEASON",year:2024,art:"ice",genres:["Anime"],p:12,f:12,progress:"COMPLETED_AVAILABLE",rating:9.6},
    {id:"bac",name:"Khúc Ca Gió Bấc",type:"TV_SEASON",year:2022,art:"cloud",genres:["Phiêu lưu"],p:24,f:5,rating:6.5,progress:"IN_PROGRESS"},
    {id:"hai-dang",name:"Người Gác Hải Đăng Ở Cuối Bờ Biển Phía Bắc",type:"MOVIE",year:2021,art:"sea",genres:["Đời thường"],p:1},
    {id:"dao-gio",name:"Đảo Gió",type:"TV_SEASON",year:2020,art:"sea",genres:["Anime"],p:12,f:2,rating:4},
    {id:"cang-mua",name:"Mưa Ở Thành Phố Cảng",type:"MOVIE",year:2019,art:"night",genres:["Tâm lý"],p:1,rating:7}
  ];
  const fixturePlaces = ["Bờ Cát","Ga Xép","Cảng Nhỏ","Đồi Hoa","Bến Sông","Phố Cũ","Thung Lũng","Hải Đăng","Sân Ga","Cánh Đồng","Rặng Thông","Đảo Xa"];
  const fixtureStories = ["Lá Thư","Chiếc Vé","Cuốn Sổ","Bản Đồ","Bản Tin","Tiếng Chuông","Ánh Đèn","Chuyến Tàu","Ngày Mưa","Buổi Sớm","Làn Gió","Mùa Nắng"];
  const catalogueMore = fixtureStories.flatMap((story,i) => fixturePlaces.map((place,j) => ({
    id: "fixture-"+i+"-"+j, name: story+" Ở "+place, type: "MOVIE", year: j===11 ? null : 2010+j,
    art: ["autumn","sea","night","rose","ice","gold"][(i+j)%6],
    genres: [["Đời thường"],["Phiêu lưu"],["Bí ẩn"],["Hài"]][(i+j)%4], p:1
  })));
  const find = id => titles.find(title => title.id === id) || archiveTitles.find(title => title.id === id) ||
    catalogueMore.find(title => title.id === id);
  const snapshots = new Set(["unstarted", "completed", "next", "blocked", "hidden-successor", "restarted", "history-deleted", "hidden-restarted", "hidden-history-deleted", "finale-finished"]);
  const titleUrl = (title, snapshot = "", withoutFranchise = false) => `${title.type === "MOVIE" ? urls.movie : urls.series}?title=${title.id}${snapshots.has(snapshot) ? "&state=" + snapshot : ""}${withoutFranchise ? "&withoutFranchise=1" : ""}`;
  const number = value => new Intl.NumberFormat("vi-VN").format(value);
  const decimal = value => new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
  const esc = value => String(value).replace(/[&<>"']/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const params = new URLSearchParams(location.search);
  const fragment = () => new URLSearchParams(location.hash.slice(1));
  const currentTitle = (fallback, isMovie) => {
    const t = find(params.get("title"));
    return t && (t.type === "MOVIE") === isMovie ? t : find(fallback);
  };
  // Durations for the offline episode examples, in seconds. Null means the fixture has no duration.
  const episodeDurations = {
    autumn: [1440, 1420, 1440, 1450, 1440, 1440, null, 1440],
    wind: [1455, 1412, 1430, null, 1472, 1443, 1408]
  };
  function episodes(title, snapshot = "") {
    const data = title.id === "autumn" ? autumnEpisodes : title.id === "wind" ? windEpisodes : [];
    const visible = Array.from({ length: snapshot === "finale-finished" ? title.p : title.v ?? title.p }, (_, i) => ({
      label: i + 1, name: data[i]?.[0], synopsis: data[i]?.[1], playable: i < title.p,
      watched: i < (title.f ?? 0), seconds: title.id === "autumn" && i === 2 ? 745 : 0,
      duration: i < title.p ? episodeDurations[title.id]?.[i] ?? null : null
    })).filter(episode => !snapshot.startsWith("hidden-") || title.id !== "autumn" || episode.label !== 3);
    if (!snapshots.has(snapshot)) return visible;
    for (const episode of visible) {
      episode.seconds = 0;
      episode.watched = episode.playable && (["completed","finale-finished","blocked"].includes(snapshot) ||
        (["next", "hidden-successor"].includes(snapshot) && episode.label < title.p && episode.label <= 2));
    }
    return visible;
  }
  function watchUrl(title, episode = 1, mode = "episode", snapshot = "", withoutFranchise = false) {
    const state = snapshots.has(snapshot) ? "&amp;snapshot=" + snapshot : "";
    return `${urls.watch}?from=batch-b&amp;title=${title.id}&amp;episode=${episode}&amp;mode=${mode}${state}${withoutFranchise ? "&amp;withoutFranchise=1" : ""}`;
  }
  return { urls, types, statuses, progress, roles, titles, catalogueMore, find, fragment, titleUrl, currentTitle, number, decimal, esc, params, episodes, snapshots, watchUrl };
})();
