"use strict";

// Opt-in handoff from Batch B. Opening the approved Batch A M7 by itself still shows its original fixtures.
(() => {
  if (B.params.get("from") !== "batch-b") return;
  const title = B.find(B.params.get("title"));
  const ordinal = Number(B.params.get("episode"));
  const movie = title?.type === "MOVIE";
  const snapshot = B.params.get("snapshot") || "";
  const withoutFranchise = B.params.get("withoutFranchise") === "1";
  const archived = B.params.get("archive") === "1";
  const originalNames = ["Chuyến tàu sớm","Ga nhỏ trên đồi","Lá đỏ bên sông","Gió đầu đông","Bức thư cũ",
    "Phố đèn lồng và người bán đèn già cuối con hẻm nhỏ","Đặc biệt","Người lái đò"];
  const originalList = archived && title?.id === "autumn";
  const visible = title ? B.episodes(originalList ? { ...title, v: 9 } : title, snapshot) : [];
  if (originalList) for (const item of visible) {
    item.name = originalNames[item.label - 1];
    item.displayLabel = item.label === 7 ? "6.5" : item.label >= 8 ? String(item.label - 1) : String(item.label);
    if (!snapshot && item.label === 3) item.seconds = 754;
    if (!snapshot && item.label === 4) item.seconds = 310;
  }
  const archiveQuery = href => archived ? href + "&amp;archive=1" : href;
  const episode = visible.find(e => e.label === ordinal && e.playable);
  const showOnly = selected => {
    for (const example of document.querySelectorAll("main > .mk-state")) {
      if (example !== selected) example.style.display = "none";
    }
  };
  if (!episode) {
    const unavailable = document.querySelector('section[aria-labelledby="s5"]');
    unavailable.querySelector("h2").textContent = "Video không khả dụng";
    const grid = unavailable.querySelector(".mk-grid");
    const fallback = grid.lastElementChild;
    grid.replaceChildren(fallback);
    const back = fallback.querySelector("a");
    back.href = title ? B.titleUrl(title,snapshot,withoutFranchise) : B.urls.browse;
    if (!title) back.textContent = "Duyệt phim";
    document.title = "Video không khả dụng · M7 · Yuumé";
    showOnly(unavailable);
    return;
  }
  const section = document.querySelector(`section[aria-labelledby="${movie ? "s5f" : "s1"}"]`);
  const view = section.querySelector(".watch");
  const heading = section.querySelector("h2");
  const player = view.querySelector(".pwrap");
  const back = view.querySelector(".under h3 a");
  const label = e => `Tập ${e.displayLabel || e.label}${e.name ? " · " + e.name : ""}`;
  const fullLabel = movie ? title.name : `${title.name} · ${label(episode)}`;
  const resumed = B.params.get("mode") === "resume";
  const validDuration = value => Number.isFinite(value) && value > 0;
  const position = (value, duration) => Number.isFinite(value) && validDuration(duration)
    ? Math.min(duration, Math.max(0, value)) : 0;
  const resumePosition = (saved, total, watched) => {
    if (!Number.isFinite(saved) || saved <= 0) return 0;
    if (!validDuration(total)) return watched ? 0 : saved;
    return saved < total ? saved : 0;
  };
  const duration = movie ? (archived && title.id === "city" ? 6480 : 6000) : episode.duration;
  const savedSeconds = movie && title.id === "city" ? (archived ? 3730 : 2538) : episode.seconds;
  const seconds = resumed ? resumePosition(savedSeconds, duration, episode.watched) : 0;
  const formatTime = time => {
    const whole = Math.floor(time);
    const parts = [Math.floor(whole / 60), whole % 60];
    if (whole >= 3600) parts.splice(0, 1, Math.floor(whole / 3600), parts[0] % 60);
    return parts.map((part, index) => index === 0 && parts.length === 3 ? String(part) : String(part).padStart(2, "0")).join(":");
  };
  document.title = `${fullLabel} · M7 · Yuumé`;
  heading.textContent = "M7 · Trang xem (từ Batch B)";
  player.setAttribute("aria-label", fullLabel);
  player.querySelector(".video-label").textContent = "Sẵn sàng · khung video minh họa";
  const seek = player.querySelector(".seek");
  const hasDuration = validDuration(duration);
  const percentage = hasDuration ? seconds / duration * 100 : 0;
  seek.setAttribute("aria-valuemax", hasDuration ? duration : 0);
  seek.setAttribute("aria-valuenow", hasDuration ? seconds : 0);
  seek.setAttribute("aria-valuetext", hasDuration ? `${formatTime(seconds)} trên ${formatTime(duration)}` : "Chưa có thời lượng");
  if (!hasDuration) seek.setAttribute("aria-disabled", "true");
  seek.querySelectorAll(".buf, .tip").forEach(el => el.remove());
  seek.querySelectorAll(".fill, .thumb").forEach(el => el.style[el.classList.contains("fill") ? "width" : "left"] = `${percentage}%`);
  player.querySelector(".time").textContent = `${formatTime(seconds)} / ${hasDuration ? formatTime(duration) : "--:--"}`;
  const play = player.querySelector('[aria-label="Tạm dừng"]');
  play.setAttribute("aria-label", "Phát");
  play.querySelector("use").setAttribute("href", "#i-play");
  back.textContent = title.name;
  back.href = B.titleUrl(title, snapshot, withoutFranchise);
  view.querySelector(".under p").textContent = movie ? B.types[title.type] : label(episode);
  const note = document.createElement("p");
  note.className = "meta muted";
  note.textContent = "Khung xem thử mở ở trạng thái tạm dừng. Mở mục lục để xem đầy đủ các ví dụ M7 đã duyệt.";
  heading.after(note);
  if (!movie) {
    const list = view.querySelector(".ep-list");
    const previous = visible[visible.indexOf(episode) - 1];
    const previousLink = view.querySelector("[data-previous]");
    if (previous?.playable) {
      previousLink.href = archiveQuery(B.watchUrl(title, previous.label, "episode", snapshot, withoutFranchise))
        .replaceAll("&amp;", "&");
    } else {
      previousLink.remove();
    }
    const next = visible.find(e => e.label === episode.label + 1 && e.playable);
    const nextButton = view.querySelector(".under button");
    if (!next) nextButton.remove();
    if (next) nextButton.onclick = () => { location.href = archiveQuery(B.watchUrl(title, next.label, "next", snapshot, withoutFranchise)).replaceAll("&amp;", "&"); };
    view.querySelector(".ep-panel .spread .meta").textContent = `${visible.filter(item => item.playable).length} tập xem được`;
    list.innerHTML = visible.map(e => {
      const known = e.playable && validDuration(e.duration);
      const hasSavedTime = Number.isFinite(e.seconds) && e.seconds > 0;
      const elapsed = position(e.seconds, e.duration);
      const resumeAt = resumePosition(e.seconds, e.duration, e.watched);
      const progress = known && !e.watched && elapsed < e.duration ? elapsed / e.duration * 100 : 0;
      const thumb = `<span class="thumbbox"><span class="thumb${e.playable ? "" : " none"}">
        ${known ? `<span class="dur">${formatTime(e.duration)}</span>` : e.playable ? "" : "Chưa có ảnh"}</span>
        ${progress > 0 ? `<span class="progress" aria-hidden="true"><span style="width:${progress.toFixed(2)}%"></span></span>` : ""}</span>`;
      const status = !e.playable ? "Chưa có video" : e.watched ? "Đã xem" :
        hasSavedTime ? (resumeAt > 0 ? "Xem tiếp từ " + formatTime(resumeAt) : "Xem từ đầu") :
        known ? "Chưa xem" : "Chưa xem · chưa rõ thời lượng";
      const check = e.playable && e.watched ? '<svg class="icon" aria-hidden="true"><use href="#i-check"/></svg>' : "";
      const description = `<span class="stack" style="gap:2px"><span class="lbl">${label(e)}</span>
        <span class="st${check ? " ok" : ""}">${check}${e.label === ordinal ? "Đang mở · " : ""}${status}</span></span>`;
      return e.playable ? `<li><a class="ep" href="${archiveQuery(B.watchUrl(title, e.label, hasSavedTime ? "resume" : "episode", snapshot, withoutFranchise))}"
        ${e.label === ordinal ? 'aria-current="page"' : ""}>${thumb}${description}</a></li>` :
        `<li><div class="ep ep-unavailable">${thumb}${description}</div></li>`;
    }).join("");
  }
  // The rest of M7 is an approved set of examples. This handoff shows only the selected example.
  showOnly(section);
  if (movie) section.querySelectorAll(".mk-canvas")[1].style.display = "none";
  window.addEventListener("load", () => {
    if (document.activeElement === document.body) player.focus({ preventScroll: true });
  }, { once: true });
})();
