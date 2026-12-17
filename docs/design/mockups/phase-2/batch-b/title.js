"use strict";

(() => {
  const { main, button, link, art, heading, state, focus, tile, tiles, rail, refreshRails, setupReview, confirm, say } = UI;
  const { urls, titleUrl, watchUrl, episodes, statuses, esc, find } = B;
  const movie = UI.screen === "m5";
  const common = { normal: "Bình thường", unstarted: "Chưa xem", completed: "Đã xem hết",
    restarted: "Sau khi đặt lại tiến độ", "history-deleted": "Sau khi xóa lịch sử", loading: "Đang tải trang phim",
    error: "Lỗi tải trang phim", empty: "Sắp có · chưa phát được", missing: "404 · phim không tồn tại", hidden: "404 · phim không khả dụng" };
  const scenarios = movie ? {
    ...common, restart: "Xác nhận đặt lại tiến độ", "restart-saving": "Đang đặt lại tiến độ", "restart-error": "Lỗi đặt lại tiến độ",
    history: "Xác nhận xóa lịch sử phim", "history-saving": "Đang xóa lịch sử", "history-error": "Lỗi xóa lịch sử", "franchise-film": "Phim lẻ thuộc loạt phim", "no-franchise": "Loạt phim không hiển thị"
  } : {
    ...common, next: "Có tập phát được kế tiếp", blocked: "Tập kế tiếp chưa có video", "hidden-successor": "Thứ tự tập có khoảng trống",
    "finale-finished": "Snapshot đã xem tập công bố cuối", "hidden-restarted": "Đã đặt lại tiến độ khi có khoảng trống", "hidden-history-deleted": "Đã xóa lịch sử khi có khoảng trống",
    "no-episodes": "Chưa có tập hiển thị", "episodes-error": "Lỗi riêng danh sách tập", "episodes-loading": "Đang tải riêng danh sách tập",
    "similar-empty": "Không đủ điều kiện gợi ý", "similar-error": "Lỗi riêng phim tương tự",
    "no-expected": "Chưa có số tập dự kiến", "no-franchise": "Title không có thông tin franchise"
  };
  let variant;
  let title;
  let titleState;
  let hideFranchise;
  let playbackSnapshot;
  const openWatch = (ordinal,mode) => watchUrl(title,ordinal,mode,playbackSnapshot,hideFranchise);
  let episodeList;
  let lists;
  let rating;
  let status;
  let history;
  let prior;
  let episodeFailure;
  let similarFailure;
  const titleComing = () => !title.p;
  const statusIcon = {
    PLANNING: "◷", WATCHING: "▶", COMPLETED: "✓", PAUSED: "Ⅱ", DROPPED: "×", REWATCHING: "↻"
  };

  const ratingLabel = () => rating == null ? "Chấm điểm" : "Điểm của tôi: " + B.decimal(rating) + "/10";

  function personalControls() {
    const options = Object.entries(statuses).filter(([key]) => key !== "NONE");
    const current = status ? statuses[status] : "Chưa đặt trạng thái";
    return `<div class="row b-title-controls" role="group" aria-label="Phim này với bạn">
      ${watchAction()}
      <div class="b-status-host">
        ${button(`${UI.glyph(statusIcon[status] || "◉")} ${current} ${UI.glyph("⌄")}`,
          'data-status id="title-status-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="title-status-menu"')}
        <div class="b-status-menu" id="title-status-menu" role="menu" aria-label="Trạng thái xem" hidden>
          ${options.map(([key,label]) => button(`${UI.glyph(status === key ? "✓" : statusIcon[key])} ${label}`,
            `data-pick-status="${key}" role="menuitemradio" aria-checked="${status === key}" tabindex="-1"`, "ghost")).join("")}
          ${status ? '<div role="separator"></div>' + button("Bỏ trạng thái xem", 'data-pick-status="" role="menuitem" tabindex="-1"', "ghost") : ""}
        </div>
      </div>
      ${button(`${UI.glyph("＋")} Danh sách`, 'data-membership aria-haspopup="dialog"')}
      ${button(`${UI.glyph("☆")} <span data-rating-text>${ratingLabel()}</span>`, 'data-rating aria-haspopup="dialog"')}
      ${actions()}</div>`;
  }

  function showStatusMenu(opened, moveFocus = true) {
    const menu = main.querySelector("#title-status-menu");
    if (!menu) return;
    const trigger = main.querySelector("[data-status]");
    menu.hidden = !opened;
    trigger.setAttribute("aria-expanded", opened);
    if (moveFocus) focus(opened ? menu.querySelector('[aria-checked="true"]') || menu.firstElementChild : trigger);
  }

  main.addEventListener("keydown", event => {
    if (!event.target.closest(".b-status-host")) return;
    const menu = main.querySelector("#title-status-menu");
    const key = event.key;
    if (menu.hidden) {
      if (["ArrowDown", "ArrowUp"].includes(key)) { event.preventDefault(); showStatusMenu(true); }
      return;
    }
    if (key === "Escape" || key === "Tab") {
      if (key === "Escape") event.preventDefault();
      showStatusMenu(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    const items = [...menu.querySelectorAll("button")];
    const delta = key === "ArrowDown" ? 1 : -1;
    const index = items.indexOf(document.activeElement);
    focus(items[key === "Home" ? 0 : key === "End" ? items.length - 1 : (index + delta + items.length) % items.length]);
  });
  document.addEventListener("click", event => {
    if (!event.target.closest(".b-status-host")) showStatusMenu(false, false);
  });

  function watchAction() {
    if (titleComing()) return '<p class="b-eyebrow">Sắp có</p><p class="b-quiet">Chưa có video để phát.</p>';
    if (movie) {
      const watch = titleState === "completed" ? ["Xem lại", "replay"] : titleState === "unstarted" ? ["Xem phim", "episode"] : ["Xem tiếp", "resume"];
      return `<div class="row">${link(UI.glyph("▶") + " " + watch[0], openWatch(1, watch[1]), "primary")}
        ${watch[1] === "resume" ? '<span class="b-quiet">Tiếp tục tại 42:18</span>' : ""}</div>`;
    }
    const resume = episodeList.find(e => e.seconds > 0 && e.playable);
    const first = episodeList.find(e => e.playable);
    const previous = episodeList.filter(e => e.watched && e.playable).at(-1);
    if (!first) return '<p class="b-eyebrow">Sắp có</p>';
    if (["next", "blocked", "hidden-successor"].includes(titleState) && previous) {
      const successor = episodeList.find(e => e.label === previous.label + 1);
      if (successor?.playable) return link(`▶ Tập tiếp theo · Tập ${successor.label}`, openWatch(successor.label, "next"), "primary");
      return `<div class="row">${link(`▶ Xem lại tập ${previous.label}`, openWatch(previous.label, "replay"), "primary")}
        <span class="b-quiet">Tập tiếp theo chưa có.</span></div>`;
    }
    if (titleState === "completed") return link("▶ Xem lại tập " + first.label, openWatch(first.label, "replay"), "primary");
    if (resume) return `<div class="row">${link(`▶ Xem tiếp tập ${resume.label}`, openWatch(resume.label, "resume"), "primary")}
      <span class="b-quiet">Tiếp tục tại 12:25</span></div>`;
    return link(`▶ Xem tập ${first.label}`, openWatch(first.label, "episode"), "primary");
  }

  function masthead() {
    const synopsis = title.fullSynopsis || title.summary || (title.franchise ? "Những chuyến tàu vẫn đều đặn đi qua thung lũng. Lần này, câu chuyện theo chân những người ở lại trên sân ga." : "");
    const long = synopsis.length>145;
    return `<header class="b-hero b-title-hero">${art(title.art,"b-hero-art")}
      <div class="b-title-layout">${art(title.art,"b-title-poster")}<div class="b-title-info">
        ${title.franchise && !hideFranchise ? `<p><a class="b-link" href="${urls.franchise}">Hành Trình Mùa Thu</a>
         </p>` : ""}
        ${heading(esc(title.name),"title-heading",1)}
        ${title.alt ? `<p lang="ja-Latn" class="b-quiet">${title.alt}</p>` : ""}
        ${synopsis ? `<div class="b-title-synopsis"><p id="title-synopsis"${long ? ' class="b-clamp-synopsis"' : ""}>${esc(synopsis)}</p>
          ${long ? button("Xem thêm",'data-synopsis aria-controls="title-synopsis" aria-expanded="false"',"ghost") : ""}</div>` : ""}
        ${personalControls()}
      </div></div></header>`;
  }

  function credits() {
    if (!["autumn","city"].includes(title.id)) return "";
    return `<section class="b-section" aria-labelledby="e-kip">${heading("Ê-kíp","e-kip")}
      <dl class="b-credits"><div><dt>Đạo diễn</dt><dd>${title.id==="autumn" ? "Mai Lam" : "Vũ Sơn"}</dd></div>
        <div><dt>Diễn viên</dt><dd>${title.id==="autumn" ? "Khánh Nguyên, An Hạ" : "Hải Tùng, Bảo Thư"}</dd></div></dl></section>`;
  }

  function parts() {
    if (!title.franchise || hideFranchise) return "";
    const visible=B.titles.filter(t=>t.franchise).sort((a,b)=>a.franchise-b.franchise);
    const items=visible.map(part=>`<li><a class="b-part-link" href="${B.esc(titleUrl(part))}" ${part.id===title.id ? 'aria-current="page"' : ""}>
      ${art(part.art,"b-part-art")}<strong>${esc(part.name)}</strong>
      <span>${esc(part.part || B.types[part.type])} · ${esc(B.roles[part.role])}</span>
      <small>Thứ tự xem · ${part.franchise}</small>
      ${part.id===title.id ? "<small>Đang mở</small>" : ""}</a></li>`);
    return `<section class="b-section b-parts" aria-labelledby="phan-heading"><div class="spread">
      ${heading("Các phần","phan-heading")}<a class="b-link" href="${urls.franchise}">Xem loạt phim →</a></div>
      ${rail("parts-rail","Các phần theo thứ tự xem",items)}</section>`;
  }

  function episodeRow(episode) {
    const watching = episode.playable && !episode.watched && episode.seconds>0;
    const mode=watching ? "resume" : episode.watched ? "replay" : "episode";
    const status=!episode.playable ? "Chưa có video" : episode.watched ? "Đã xem" : watching ? "Đang xem dở · 12:25" : "Chưa xem";
    const name=`Tập ${episode.label}${episode.name ? " · "+episode.name : ""}`;
    const href=openWatch(episode.label,mode);
    const palette=["gold","ice","autumn","sea","rose","night","cloud","dawn"];
    const episodeArt=title.id==="autumn" ? palette[(episode.label-1)%palette.length] : title.art;
    const picture=`<span class="b-episode-thumb">${art(episode.playable ? episodeArt : "fallback")}
      ${episode.playable ? '<span class="b-episode-play" aria-hidden="true">▶</span>' : ""}
      ${watching && episode.duration && episode.seconds<=episode.duration ?
        `<progress class="b-progress" value="${episode.seconds}" max="${episode.duration}" aria-label="Tiến độ tập ${episode.label}"></progress>` : ""}</span>`;
    const caption=`<strong class="b-episode-title">${esc(name)}</strong>`;
    return `<li class="b-episode-card${watching ? " b-in-progress" : ""}">
      ${episode.playable ? `<a class="b-episode-open" href="${href}" aria-label="${watching ? "Xem tiếp" : episode.watched ? "Xem lại" : "Xem"} ${esc(name)}">${picture}${caption}</a>` :
        `<div class="b-episode-open">${picture}${caption}</div>`}
      <p class="b-quiet">${episode.watched && episode.playable ? UI.glyph("✓")+" " : ""}${status}</p>
      <details class="b-synopsis" data-episode-synopsis="${episode.label}">
        <summary>Tóm tắt tập ${episode.label}</summary><p></p></details></li>`;
  }

  function episodeSection() {
    if (movie) return "";
    const finished=episodeList.filter(e=>e.playable&&e.watched).length;
    const expected=variant!=="no-expected" ? title.planned : null;
    const counters=`<p class="b-counts"><span>${title.p}${expected && title.p ? "/"+expected : ""} tập xem được</span>
      ${title.p ? `<span>Đã xem ${finished}/${title.p} tập</span>` : ""}</p>
      ${title.p ? `<progress class="b-progress b-series-progress" value="${finished}" max="${title.p}" aria-label="Số tập đã xem trên số tập xem được"></progress>` : ""}
      <p class="b-quiet">${episodeList.length} tập đã được công bố${episodeList.length>title.p ? " · "+(episodeList.length-title.p)+" tập chưa có video" : ""}${expected && !title.p ? " · Dự kiến "+expected+" tập" : ""}</p>`;
    let contents;
    if (episodeFailure) contents=episodeFailure==="loading" ? state("loading","Đang tải danh sách tập…") :
      state("error","Không tải được danh sách tập","",button("Thử lại","data-episodes-retry"));
    else if (!episodeList.length) contents=state("empty","Chưa có tập","Khi tập được công bố, bạn sẽ thấy ở đây.");
    else contents=tiles(episodeList.map(episodeRow),"b-episode-grid");
    return `<section class="b-section" aria-labelledby="danh-sach-tap" id="ep-section">
      ${heading("Danh sách tập","danh-sach-tap")}${counters}${contents}</section>`;
  }

  function related() {
    if (variant === "similar-empty") return "";
    const candidates = B.titles.filter(t => t.id !== title.id && t.p && (!title.franchise || hideFranchise || !t.franchise))
      .map(t => ({ title: t, overlap: t.genres.filter(genre => title.genres.includes(genre)),
        union: new Set([...t.genres, ...title.genres]).size }))
      .filter(p => p.overlap.length).sort((a,b) => b.overlap.length - a.overlap.length ||
        b.overlap.length / b.union - a.overlap.length / a.union || B.titles.indexOf(a.title) - B.titles.indexOf(b.title));
    const seen = new Set();
    const cards = candidates.filter(({ title: t }) => {
      if (!t.franchise || hideFranchise) return true;
      if (seen.has("autumn")) return false;
      seen.add("autumn");
      return true;
    }).slice(0, 6).map(({ title: t, overlap }) => tile(t, { href: titleUrl(t,"",hideFranchise && Boolean(t.franchise)), note: "Cùng thể loại: " + overlap.slice(0,2).join(", ") }));
    if (!similarFailure && !cards.length) return "";
    return `<section class="b-section" aria-labelledby="tuong-tu" id="similar-section">${heading("Phim tương tự", "tuong-tu")}
      ${similarFailure ? state("error", "Không tải được phim tương tự", "", button("Thử lại", "data-similar-retry")) : tiles(cards)}</section>`;
  }

  function actions() {
    if (!prior && !history) return "";
    return `<details class="b-title-more"><summary aria-label="Thao tác khác">•••</summary>
      <div class="stack">${prior && title.p ? button("Đặt lại tiến độ", 'data-restart aria-haspopup="dialog"') : ""}
      ${history ? button(movie ? "Xóa lịch sử phim này…" : "Xóa lịch sử phần này…", 'data-history aria-haspopup="dialog"') : ""}
      <a class="b-link" href="${urls.library}#tab=history">Lịch sử xem →</a></div></details>`;
  }

  function show() {
    if (["loading", "error", "missing", "hidden"].includes(variant)) {
      const failed = variant === "error";
      const loading = variant === "loading";
      main.innerHTML = `${heading(loading ? "Trang phim" : failed ? "Trang phim chưa tải được" : "Không tìm thấy phim", "title-heading", 1)}
        ${loading ? state("loading", "Đang tải thông tin phim…") : failed ? state("error", "Không tải được thông tin phim", "", button("Thử lại", "data-retry")) :
          state("empty", "Phim không khả dụng", "Bạn có thể trở lại danh mục để tìm phim khác.", link("Duyệt phim", urls.browse, "primary"))}`;
      return;
    }
    const relatedSection=related();
    const partSection=parts();
    const creditSection=credits();
    const nav=[
      ...(partSection ? [["phan-heading","Các phần"]] : []),
      ...(!movie ? [["danh-sach-tap","Danh sách tập"]] : []),
      ...(creditSection ? [["e-kip","Ê-kíp"]] : []),
      ...(relatedSection ? [["tuong-tu","Phim tương tự"]] : []),

    ];
    const fromList=B.params.get("list");
    main.classList.add("b-title-main");
    main.innerHTML=`<nav aria-label="Đường dẫn trang phim" class="b-quiet">
      <a href="${urls.home}">Trang chủ</a> › <a href="${urls.browse}">Duyệt phim</a> ›
      <span aria-current="page">${esc(title.name)}</span></nav>${masthead()}${fromList ? `<a class="b-link" href="${urls.lists}?list=${encodeURIComponent(fromList)}">← Về danh sách riêng</a>` : ""}
      <div class="b-detail-columns">
      <aside aria-label="Thông tin phim">${esc(UI.titleMeta(title))}${movie && title.id === "city" ? " · 1 giờ 40 phút" : ""}</aside>
      <div>
      ${nav.length ? `<nav class="b-title-sections" aria-label="Nội dung trang phim">${nav.map(([id,label])=>`<a class="b-link" href="#${id}">${label}</a>`).join("")}</nav>` : ""}
      ${partSection}${episodeSection()}${creditSection}${relatedSection}</div></div>`;
    refreshRails();
  }

  function showPersonal(trigger, purpose) {
    if (purpose==="membership") return Lists.membership(trigger,lists,title,"",{fromTitle:true});
    Rating.open(trigger,rating,value=>{
      rating=value;
      trigger.querySelector("[data-rating-text]").textContent=ratingLabel();
      say(value==null ? "Đã xóa điểm của tôi." : "Đã lưu điểm của tôi.");
    });
  }

  function progressDialog(kind, pending = false, failure = false) {
    const restart = kind === "restart";
    const disclosure = main.querySelector(".b-title-more");
    if (disclosure) disclosure.open = true;
    confirm(() => main.querySelector(`[data-${kind}]`) || main.querySelector("#title-heading"), {
      title: restart ? "Đặt lại tiến độ?" : movie ? "Xóa lịch sử phim này?" : "Xóa lịch sử phần phim này?",
      message: restart ?
        `Đặt tiến độ của ${movie ? "phim này" : "tất cả tập trong phần này"} về đầu. Lịch sử xem và mốc hoàn thành trong lịch sử được giữ. Trạng thái xem, điểm và danh sách riêng giữ nguyên.` :
        `Xóa tiến độ, lịch sử xem và lựa chọn ẩn khỏi Đang xem của ${movie ? "phim này" : "phần phim này"}.
        Trạng thái xem, điểm và danh sách riêng được giữ.`,
      accept: restart ? "Đặt lại tiến độ" : "Xóa lịch sử",
      success: restart ? "Đã đặt lại tiến độ. Bạn có thể mở phim từ đầu." : "Đã xóa lịch sử của phim này.",
      destructive: !restart, pending, failure,
      onSuccess() {
        prior = false;
        if (!restart) history = false;
        const gap = playbackSnapshot.startsWith("hidden-") ? "hidden-" : "";
        playbackSnapshot = gap + (restart ? "restarted" : "history-deleted");
        episodeList = episodeList.map(episode => ({ ...episode, watched: false, seconds: 0 }));
        titleState = "unstarted";
        show();
      }
    });
  }

  function setup(key, selectedTitle = B.currentTitle(movie ? "city" : "autumn", movie)) {
    const requested = B.params.get("title");
    const entry = find(requested);
    if (requested && (!entry || (entry.type === "MOVIE") !== movie) && !["missing","hidden"].includes(key)) key="missing";
    variant = key;
    hideFranchise = key === "no-franchise" || B.params.get("withoutFranchise") === "1";
    title = { ...(key === "franchise-film" ? find("alternate") : selectedTitle) };
    if (["empty", "no-episodes"].includes(key)) title.p = 0;
    if (key === "no-episodes") title.v = 0;
    lists = { lists: Lists.sample(), next: 1 };
    rating = key === "unstarted" ? null : title.rating;
    status = key === "unstarted" || title.status === "NONE" ? "" : title.status;
    episodeFailure = key === "episodes-error" ? "error" : key === "episodes-loading" ? "loading" : "";
    similarFailure = key === "similar-error";
    playbackSnapshot = B.snapshots.has(key) ? key : "";
    episodeList = episodes(title, playbackSnapshot);
    title.p = episodeList.filter(episode => episode.playable).length;
    titleState = key === "finale-finished" ? "completed" : /(?:restarted|history-deleted)$/.test(key) ? "unstarted" : key;
    if (key === "normal" || key === "franchise-film" || key === "no-franchise") {
      if (title.progress === "COMPLETED_AVAILABLE") titleState = "completed";
      else if (movie && title.progress !== "IN_PROGRESS") titleState = "unstarted";
      else if (!movie && title.f > 0 && !episodeList.some(episode => episode.seconds > 0)) titleState = "next";
    }
    prior = !!title.p && (movie ? titleState !== "unstarted" : episodeList.some(e => e.seconds > 0 || e.watched));
    history = prior || key.endsWith("restarted");
    show();
    if (["restart", "restart-saving", "restart-error", "history", "history-saving", "history-error"].includes(key)) {
      progressDialog(key.split("-")[0], key.endsWith("-saving"), key.endsWith("-error"));
    }
  }

  main.addEventListener("click", event => {
    const action = event.target.closest("button");
    if (!action) return;
    if (action.hasAttribute("data-status")) showStatusMenu(main.querySelector("#title-status-menu").hidden);
    if (action.hasAttribute("data-pick-status")) {
      status = action.dataset.pickStatus;
      main.querySelector(".b-title-controls").outerHTML = personalControls();
      focus(main.querySelector("[data-status]"));
      say(status ? "Đã cập nhật trạng thái xem." : "Đã bỏ trạng thái xem.");
    }
    for (const purpose of ["rating", "membership"]) if (action.hasAttribute("data-" + purpose)) showPersonal(action, purpose);
    if (action.hasAttribute("data-restart")) progressDialog("restart");
    if (action.hasAttribute("data-history")) progressDialog("history");
    if (action.hasAttribute("data-retry")) { setup("normal", title); focus(main.querySelector("h1")); }
    if (action.hasAttribute("data-episodes-retry")) {
      episodeFailure = "";
      main.querySelector("#ep-section").outerHTML = episodeSection();
      focus(main.querySelector("#danh-sach-tap"));
    }
    if (action.hasAttribute("data-similar-retry")) {
      similarFailure = false;
      main.querySelector("#similar-section").outerHTML = related();
      focus(main.querySelector("#tuong-tu"));
    }
    if (action.hasAttribute("data-synopsis")) {
      const opened=action.getAttribute("aria-expanded")!=="true";
      action.setAttribute("aria-expanded",opened);
      action.textContent=opened ? "Thu gọn" : "Xem thêm";
      main.querySelector("#title-synopsis").classList.toggle("b-clamp-synopsis",!opened);
    }
  });

  // Synopsis belongs to EpisodeDetail. Open one fixture detail at a time instead of assuming a field on EpisodeSummary.
  main.addEventListener("toggle", event => {
    const detail = event.target;
    if (!detail.open || !detail.matches("[data-episode-synopsis]") || detail.dataset.loaded) return;
    const entry = episodeList.find(episode => episode.label === Number(detail.dataset.episodeSynopsis));
    detail.querySelector("p").textContent = entry?.synopsis || "Chưa có tóm tắt cho tập này.";
    detail.dataset.loaded = "true";
  }, true);

  setupReview(movie ? "M5 Biến thể trang phim" : "M4-B Trang phim bộ", scenarios, key => setup(key));
})();
