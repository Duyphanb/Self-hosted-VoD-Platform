"use strict";

(() => {
  const { button, link, art, heading, focus, state, tile, tiles, rail, refreshRails, actionMenu, main, setupReview, say } = UI;
  const { find, urls, titleUrl, watchUrl } = B;
  const cold = UI.screen === "m2";
  const coldSnapshot = cold ? "unstarted" : "";
  const snapshot = title => {
    if (cold) return coldSnapshot;
    if (variant === "next-only" && title.id === "autumn") return "finale-finished";
    if (variant === "watched" && title.id === "window") return "completed";
    return "";
  };
  const homeTile = (title, additions = {}) => tile(title, { href: titleUrl(title, snapshot(title)), ...additions });
  const base = {
    normal: "Bình thường", loading: "Các nguồn đang tải", "hero-fallback": "Hero không có mục hợp lệ",
    "hero-no-art": "Hero thiếu ảnh", "hero-one": "Chỉ một banner đủ điều kiện", "pin-none": "Không ghim bộ sưu tập", "no-playable": "Danh mục chưa có phim phát được",
    "hero-error": "Lỗi riêng Hero", "pin-error": "Lỗi riêng bộ sưu tập", "pin-short": "Hàng ghim có dưới 4 phim",
    "pin-three": "Ba bộ sưu tập ghim", "added-error": "Tab Mới thêm bị lỗi", "episodes-error": "Tab cập nhật bị lỗi",
    "episode-group-fallback": "Nhóm cập nhật mới mất khả dụng",
    "episodes": "Tab Mới cập nhật tập", "episodes-empty": "Tab cập nhật rỗng", empty: "Danh mục trống"
  };
  const scenarios = cold ? base : {
    ...base, "cw-error": "Lỗi riêng Đang xem", "cw-menu": "Menu Đang xem", "cw-empty": "Không có thẻ Đang xem",
    "personal-error": "Lỗi riêng gợi ý", "personal-short": "Không đủ gợi ý",
    watched: "Seed WATCHED", "next-only": "Seed đã xem tập cuối · Phần MAIN kế tiếp", "tab-loading": "Chỉ tab đang mở tải"
  };
  const rowIds = ["hero", "continue", "pins", "personal", "added", "episodes"];
  const states = {};
  let active = "added";
  let heroIndex = 0;
  let variant = "normal";
  let manuallyPaused = false;
  let timeInSlide = 0;
  let frame = 0;
  let lastFrame = 0;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const hiddenCW = new Set();
  const shelves = [
    ["chuyen-di-cham", "Những chuyến đi chậm", ["autumn", "light", "river", "street", "window", "morning", "cloud", "sky"]],
    ["gio-va-bien", "Gió, mây và biển", ["wind", "sky", "station", "cloud"]],
    ["thanh-pho", "Thành phố lên đèn", ["city", "bell", "clock", "market"]]
  ];
  const heroTitles = () => [find("autumn"), ...(variant === "hero-one" ? [] : [find("city")])].filter(title => title.p);

  function heroSlide() {
    const item = heroTitles()[heroIndex];
    const currentSnapshot = snapshot(item);
    const film = item.type === "MOVIE";
    const progress = currentSnapshot ? null : B.episodes(item).find(episode => episode.playable && episode.seconds);
    const resumed = !currentSnapshot && (film ? item.id === "city" : Boolean(progress));
    const ordinal = film ? 1 : progress?.label || B.episodes(item,currentSnapshot).find(episode => episode.playable)?.label;
    const action = ["completed","finale-finished"].includes(currentSnapshot) ? "Xem lại tập " + ordinal : film ? resumed ? "Xem tiếp" : "Xem phim" :
      (resumed ? "Xem tiếp tập " : "Xem tập ") + ordinal;
    return `<div class="b-hero-text b-slide-copy"><p class="b-eyebrow">${UI.titleMeta(item)}</p>
      <h2 id="hero-heading" tabindex="-1">${item.name}</h2><p>${item.summary}</p>
      <div class="row">${link(UI.glyph("▶") + " " + action,
        watchUrl(item, ordinal, resumed ? "resume" : ["completed","finale-finished"].includes(currentSnapshot) ? "replay" : "episode", currentSnapshot), "primary")}
        ${link("Chi tiết", titleUrl(item, currentSnapshot))}</div></div>`;
  }

  function hero() {
    const id = "hero-heading";
    if (states.hero === "loading") return `<section class="b-hero b-home-hero b-hero-loading" aria-label="Đang tải phim đầu trang">
      <div class="b-hero-text"><p role="status">Đang tải phim đầu trang…</p><span aria-hidden="true"></span><span aria-hidden="true"></span></div></section>`;
    if (states.hero === "error") return rowState("hero", "Trang chủ", id);
    if (states.hero === "empty") {
      return `<section class="b-hero b-home-hero" aria-labelledby="${id}">${art("fallback", "b-hero-art")}
        <div class="b-hero-text">${heading(variant === "empty" ? "Chưa có phim trong danh mục" : "Khám phá danh mục", id)}
        <p>${variant === "no-playable" ? "Danh mục đã có tựa phim. Phim xem được sẽ xuất hiện khi video sẵn sàng." :
          variant === "empty" ? "Khi có tựa phim được công bố, bạn có thể tìm thấy ở mục duyệt phim." :
          "Chọn một tựa phim từ danh mục hoặc dùng bộ lọc để tìm nhanh hơn."}</p>
        <div class="row">${link("Duyệt phim", urls.browse + (variant === "empty" ? "?state=empty" : variant === "no-playable" ? "?state=coming" : ""), "primary")}</div></div></section>`;
    }
    const choices = heroTitles();
    const item = choices[heroIndex];
    return `<section class="b-hero b-home-hero" aria-label="Phim đầu trang" data-live-hero>
      ${art(variant === "hero-no-art" ? "fallback" : item.art, "b-hero-art")}
      <div data-slide>${heroSlide()}</div>
      ${choices.length > 1 ? `<div class="row b-hero-controls" role="group" aria-label="Điều khiển banner">
        ${button("←", 'aria-label="Phim trước" data-hero-step="-1"')}
        <div class="b-hero-position"><span class="b-quiet" data-hero-number>${heroIndex + 1} / ${choices.length}</span>
          <span class="b-hero-meter" aria-hidden="true"><span data-hero-meter></span></span></div>
        ${button("→", 'aria-label="Phim sau" data-hero-step="1"')}
        ${button("Tạm dừng", 'data-hero-toggle')}
      </div>` : ""}</section>`;
  }

  function updateToggle() {
    const toggle = main.querySelector("[data-hero-toggle]");
    if (!toggle) return;
    toggle.hidden = reduced.matches;
    toggle.textContent = manuallyPaused ? "Phát" : "Tạm dừng";
    toggle.setAttribute("aria-label", manuallyPaused ? "Phát chuyển banner" : "Tạm dừng chuyển banner");
  }

  function goToSlide(delta, announce = false) {
    const choices = heroTitles();
    heroIndex = (heroIndex + delta + choices.length) % choices.length;
    timeInSlide = 0;
    lastFrame = performance.now();
    const hero = main.querySelector("[data-live-hero]");
    const slide = hero.querySelector("[data-slide]");
    slide.innerHTML = heroSlide();
    const artwork = hero.querySelector(".b-hero-art");
    artwork.dataset.art = variant === "hero-no-art" ? "fallback" : choices[heroIndex].art;
    if (!reduced.matches) {
      slide.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 340 });
      artwork.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 340 });
    }
    hero.querySelector("[data-hero-number]").textContent = `${heroIndex+1} / ${choices.length}`;
    hero.querySelector("[data-hero-meter]").style.width = "0%";
    if (announce) say("Banner " + (heroIndex+1) + ": " + choices[heroIndex].name);
  }

  function scheduleHero() {
    cancelAnimationFrame(frame);
    updateToggle();
    const hero = main.querySelector("[data-live-hero]");
    if (!hero?.querySelector("[data-hero-meter]") || reduced.matches || manuallyPaused) return;
    lastFrame = performance.now();
    const advance = now => {
      if (!hero.isConnected || manuallyPaused || reduced.matches) return;
      if (!document.hidden && !hero.matches(":hover,:focus-within")) {
        timeInSlide += Math.max(0, now-lastFrame);
        if (timeInSlide >= 4000) goToSlide(1);
        hero.querySelector("[data-hero-meter]").style.width = (timeInSlide / 40) + "%";
      }
      lastFrame = now;
      frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
  }
  reduced.addEventListener("change", scheduleHero);
  document.addEventListener("visibilitychange", () => { lastFrame = performance.now(); });

  function rowState(key, name, id) {
    const kind = states[key];
    const target = key === "added" || key === "episodes" ? "tab này" : name.toLocaleLowerCase("vi");
    if (kind === "loading") {
      const wide=key==="continue";
      return `<p class="sr-only" role="status">Đang tải ${target}…</p>
        <div class="b-shelf-skeleton${wide ? " b-shelf-wide" : ""}" aria-hidden="true">${'<div><span></span><i></i></div>'.repeat(wide ? 2 : 6)}</div>`;
    }
    return state(kind,`Không tải được ${target}`,"Thử tải lại mục này.",button("Thử lại",`data-retry="${key}"`),id);
  }

  function section(key, name, content, tail = "", id = key + "-heading") {
    if (states[key] === "empty") return "";
    return `<section class="b-section" aria-labelledby="${id}"><div class="spread">${heading(name, id)}${tail}</div>
      ${states[key] === "ready" ? content : rowState(key, name, "row-" + key)}</section>`;
  }

  function continueRow() {
    if (cold) return "";
    const samples = [[find("city"),1,"resume","Xem tiếp · 42:18"], [find("wind"),3,"next","Tập tiếp theo · Tập 3"]];
    const cards = samples.filter(([film]) => !hiddenCW.has(film.id)).map(([film, ep, mode, label]) => {
      const watch = watchUrl(film, ep, mode);
      const menu = actionMenu(film.name, link(mode === "resume" ? "Xem tiếp" : "Xem tập tiếp theo",watch,"ghost") +
        link("Chi tiết",titleUrl(film),"ghost") + button("Ẩn khỏi Đang xem", `data-hide-cw="${film.id}"`, "ghost"));
      return tile(film, {wide:true, sub:label, href:watch, extra:(mode === "resume" ?
        '<progress class="b-progress" value="42" max="100" aria-label="Tiến độ Thành Phố Không Ngủ">42%</progress>' : "") + menu});
    });
    if (!cards.length && states.continue === "ready") return "";
    return section("continue", "Đang xem", rail("cw-rail","Đang xem",cards,true), `<a class="b-link" href="${urls.library}#tab=cw">Xem tất cả →</a>`);
  }

  function collectionHref(id) { return (cold ? urls.cold : urls.home) + "?collection=" + id; }

  function pinned() {
    let rows = shelves.slice(0, variant === "pin-three" ? 3 : 1);
    if (variant === "pin-short") rows = [[shelves[0][0], shelves[0][1], shelves[0][2].slice(0, 3)]];
    if (variant === "no-playable" || variant === "pin-none") rows = [];
    const content = rows.filter(([, , ids]) => ids.length >= 4).map(([id, name, ids]) =>
      `<section class="b-section"><div class="spread"><h2 class="b-heading">${name}</h2>
        <a class="b-link" href="${collectionHref(id)}">Xem tất cả <span class="sr-only">${name}</span>→</a></div>
        ${rail("pin-"+id,name,ids.map(titleId => homeTile(find(titleId))))}</section>`).join("");
    if (!content && states.pins === "ready") return "";
    if (states.pins !== "ready") return section("pins", "Bộ sưu tập", "", "", "bo-suu-tap");
    return `<div class="b-section" id="bo-suu-tap" tabindex="-1">${content}</div>`;
  }

  function personal() {
    if (cold) return "";
    const watched = variant === "watched";
    const seed = find(watched ? "window" : "autumn");
    const label = watched ? "Vì bạn đã xem " + seed.name : "Vì bạn đánh giá cao " + seed.name;
    const similar = (watched ? ["street", "morning", "cloud"] : ["street", "cloud", "sky"]).map(id => {
      const candidate = find(id);
      return tile(candidate, { note: "Cùng thể loại: " + candidate.genres.filter(g => seed.genres.includes(g)).slice(0, 2).join(", ") });
    });
    const cards = variant === "next-only" ? [
      tile(find("autumn2"), { note: '<span class="b-reason">Phần tiếp theo</span> · Chính truyện' })
    ] : similar;
    return section("personal", states.personal === "ready" ? label : "Gợi ý cho bạn", rail("personal-rail",label,cards));
  }

  function availability(tab) {
    if (states[tab] === "error" || states[tab] === "loading") return rowState(tab, "", "row-" + tab);
    if (states[tab] === "empty") return state("empty",
      tab === "added" ? "Chưa có phim mới thêm" : "Chưa có cập nhật tập", "Bạn có thể chọn tab còn lại hoặc duyệt danh mục.",
      link("Duyệt phim", urls.browse + (variant === "no-playable" ? "?state=coming" : variant === "empty" ? "?state=empty" : "")), "row-" + tab);
    if (tab === "added") return rail("added-rail","Mới thêm",["river", "wind", "autumn2", "morning", "sky", "street"].map(id => homeTile(find(id))));
    const groups = variant === "episode-group-fallback" ? [
      ["autumn", [8, 7, 6], 0],
      ["light", [6], 0],
      ["wind", [2], 0]
    ] : [
      ["wind", [7, 6, 5], 2],
      ["autumn", [8, 7, 6], 0],
      ["light", [6], 0]
    ];
    return rail("episodes-rail","Mới cập nhật tập",groups.map(([id, labels, remaining]) => {
      const title = find(id);
      const selectable = new Set(B.episodes(title, snapshot(title)).filter(ep => ep.playable).map(ep => ep.label));
      const links = labels.filter(n => selectable.has(n)).map(n =>
        `<a href="${watchUrl(title,n,"episode",snapshot(title))}" aria-label="Xem ${B.esc(title.name)}, tập ${n}">Tập ${n}</a>`);
      const detail = titleUrl(title,snapshot(title)) + "#danh-sach-tap";
      if (remaining) links.push(`<a href="${B.esc(detail)}" aria-label="Danh sách tập của ${B.esc(title.name)}, thêm ${remaining} tập">+${remaining} tập</a>`);
      return homeTile(title,{extra: `<div class="b-update">${links.join("")}</div>`});
    }));
  }

  function tabs() {
    return `<section class="b-section" aria-labelledby="b-new-heading">
      <div class="spread">${heading("Mới trên Yuumé", "b-new-heading")}
        <a class="b-link" href="${urls.browse}">Khám phá tất cả phim →</a></div>
      <div class="row" role="tablist" aria-label="Nội dung mới">
        <button class="b-tab" role="tab" type="button" id="tab-added" aria-controls="panel-added">Mới thêm</button>
        <button class="b-tab" role="tab" type="button" id="tab-episodes" aria-controls="panel-episodes">Mới cập nhật tập</button>
      </div>
      <div role="tabpanel" id="panel-added" aria-labelledby="tab-added" tabindex="0"></div>
      <div role="tabpanel" id="panel-episodes" aria-labelledby="tab-episodes" tabindex="0"></div>
    </section>`;
  }

  // The inactive tab is not rendered until selected. Its fixture state is independent of other rows.
  function selectTab(tab, moveFocus = false) {
    active = tab;
    for (const key of ["added", "episodes"]) {
      const selected = tab === key;
      const control = main.querySelector("#tab-" + key);
      const panel = main.querySelector("#panel-" + key);
      control.setAttribute("aria-selected", selected);
      control.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
      if (selected && panel.dataset.loaded !== "true") {
        panel.innerHTML = availability(key);
        panel.dataset.loaded = "true";
      }
    }
    refreshRails();
    if (moveFocus) focus(main.querySelector("#tab-" + tab), true);
  }

  function render() {
    main.classList.add("b-home-main");
    main.innerHTML = `<h1 class="sr-only" tabindex="-1">Trang chủ</h1><div data-source="hero">${hero()}</div>
      <div data-source="continue"${cold || states.continue === "empty" ? " hidden" : ""}>${continueRow()}</div>
      <div data-source="pins"${states.pins === "empty" || (states.pins === "ready" && !pinned()) ? " hidden" : ""}>${pinned()}</div>
      <div data-source="personal"${cold || states.personal === "empty" ? " hidden" : ""}>${personal()}</div>${tabs()}`;
    selectTab(active);
    scheduleHero();
    if (variant === "cw-menu") main.querySelector(".b-card-menu").open = true;
  }

  function scenario(key) {
    variant = key;
    heroIndex = 0;
    timeInSlide = 0;
    manuallyPaused = false;
    hiddenCW.clear();
    active = ["episodes", "episodes-empty", "episodes-error", "episode-group-fallback"].includes(key) ? "episodes" : "added";
    for (const id of rowIds) states[id] = key === "loading" ? "loading" : "ready";
    if (["hero-fallback", "no-playable", "empty"].includes(key)) states.hero = "empty";
    if (["no-playable", "empty"].includes(key)) for (const id of rowIds.slice(1)) states[id] = "empty";
    if (key === "cw-empty") states.continue = "empty";
    if (key === "personal-short") states.personal = "empty";
    if (key === "episodes-empty") states.episodes = "empty";
    if (key === "tab-loading") states.added = "loading";
    if (key === "cw-error") states.continue = "error";
    else if (key.endsWith("-error")) states[key.replace("pin-", "pins-").split("-")[0]] = "error";
    render();
  }

  main.addEventListener("click", event => {
    const target = event.target.closest("button");
    if (!target) return;
    if (target.matches("[role=tab]")) selectTab(target.id.slice(4), true);
    if (target.dataset.heroStep) goToSlide(Number(target.dataset.heroStep), true);
    if (target.hasAttribute("data-hero-toggle")) {
      manuallyPaused = !manuallyPaused;
      scheduleHero();
    }
    if (target.dataset.hideCw) {
      hiddenCW.add(target.dataset.hideCw);
      const row = main.querySelector('[data-source="continue"]');
      row.innerHTML = continueRow();
      refreshRails();
      focus(row.querySelector("h2") || main.querySelector("#b-new-heading"));
      say("Đã ẩn khỏi Đang xem. Lịch sử và tiến độ được giữ.");
    }
    const key = target.dataset.retry;
    if (!key) return;
    states[key] = "ready";
    if (key === "added" || key === "episodes") {
      main.querySelector("#panel-" + key).innerHTML = availability(key);
      focus(main.querySelector("#panel-" + key));
    } else {
      const content = { hero, continue: continueRow, pins: pinned, personal }[key];
      const row = main.querySelector(`[data-source="${key}"]`);
      row.innerHTML = content();
      focus(row.querySelector("[tabindex]"));
    }
    refreshRails();
    if (key === "hero") scheduleHero();
    say("Đã tải lại mục.");
  });

  // Manual tab activation keeps arrow navigation from loading another tab.
  main.addEventListener("keydown", event => {
    const target = event.target;
    if (!target.matches("[role=tab]") || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const key = { Home: "added", End: "episodes" }[event.key] || (target.id === "tab-added" ? "episodes" : "added");
    focus(main.querySelector("#tab-" + key), true);
  });

  const collection = shelves.find(([id]) => id === B.params.get("collection"));
  setupReview(cold ? "M2 Home người mới" : "M1 Home có lịch sử", scenarios, key => {
    if (!collection) return scenario(key);
    const [,name, ids] = collection;
    main.innerHTML = `<section class="b-section">${link("← Trang chủ", cold ? urls.cold : urls.home)}
      ${heading(name,"collection-title",1)}<p class="b-quiet">${ids.length} phim</p>
      ${tiles(ids.map(id => homeTile(find(id))))}</section>`;
  });
})();
