"use strict";

const UI = (() => {
  const { urls, esc } = B;
  const screen = document.body.dataset.screen;
  const main = document.querySelector("#noi-dung");
  const review = document.querySelector("#review");
  const feedback = document.querySelector("#feedback");
  const modal = document.querySelector("#b-dialog");
  const button = (label, attrs = "", variation = "secondary") => `<button type="button" class="btn btn-${variation}" ${attrs}>${label}</button>`;
  const link = (label, href, variation = "secondary", attrs = "") => `<a class="btn btn-${variation}" href="${href.replace(/&(?!amp;)/g, "&amp;")}" ${attrs}>${label}</a>`;
  const art = (name, extra = "") => `<span class="b-art ${extra}" data-art="${name || "fallback"}" aria-hidden="true"></span>`;
  const glyph = text => `<span aria-hidden="true">${text}</span>`;
  const heading = (title, id, level = 2) => `<h${level} class="${level === 1 ? "b-page-heading" : "b-heading"}" id="${id}" tabindex="-1">${title}</h${level}>`;
  const focus = (element, preventScroll = false) => element?.focus({ preventScroll });
  const option = (value, label) => `<option value="${value}">${label}</option>`;
  const select = (name, options, inline = false) => `<select class="b-select${inline ? " b-select-inline" : ""}" name="${name}">${options.map(([key,label]) => option(key,label)).join("")}</select>`;
  const navLink = (label, url, active) => `<a class="nav-link" href="${url}"${active ? ' aria-current="page"' : ""}>${label}</a>`;
  const titleMeta = title => [
    title.genres.includes("Anime") ? "Anime" : null, B.types[title.type], title.year, title.part
  ].filter(Boolean).join(" · ");

  function state(kind, title, description = "", actions = "", id = "") {
    const status = kind === "loading" ? 'role="status"' : kind === "error" ? 'role="alert"' : "";
    return `<div class="b-state" data-kind="${kind}"${id ? ` id="${id}" tabindex="-1"` : ""}>
      <div ${status}><strong>${title}</strong>${description ? `<p class="b-quiet">${description}</p>` : ""}</div>${actions}</div>`;
  }

  function tile(t, { wide = false, sub, href, note = "", extra = "", stamp = "" } = {}) {
    return `<li class="b-tile${wide ? " b-wide-card" : ""}"><a href="${(href || B.titleUrl(t)).replace(/&(?!amp;)/g, "&amp;")}"><span class="b-art-wrap">${art(t.art)}${stamp}</span>
      <strong class="b-tile-name">${esc(t.name)}</strong><span class="b-quiet">${sub ?? titleMeta(t)}</span></a>
      ${!t.p ? '<span class="b-quiet">Sắp có</span>' : ""}${note ? `<p class="b-quiet">${note}</p>` : ""}${extra}</li>`;
  }

  const tiles = (items, css = "b-tile-grid") => `<ul role="list" class="${css}">${items.join("")}</ul>`;

  function pagination(page, last) {
    if (last <= 1) return "";
    const keys = [...new Set([1, ...Array.from({length: 3}, (_, i) => page+i-1).filter(n => n >= 1 && n <= last), last])].sort((a,b)=>a-b);
    const numbers = keys.map((n,i) => (i && n-keys[i-1]>1 ? '<span aria-hidden="true">…</span>' : "") +
      button(String(n), `data-page="${n}" aria-label="Trang ${n}"${n===page ? ' aria-current="page"' : ""}`));
    return `<nav class="b-pagination" aria-label="Phân trang">
      ${button("← Trước", `data-page="${page-1}"${page<=1 ? " disabled" : ""}`)}
      ${numbers.join("")}${button("Sau →", `data-page="${page+1}"${page>=last ? " disabled" : ""}`)}</nav>`;
  }

  function rail(id, name, items, wide = false) {
    return `<div class="b-rail" data-rail>
      <div class="b-rail-view" id="${id}" role="region" aria-label="${esc(name)}" tabindex="0">
        ${tiles(items, "b-rail-track" + (wide ? " b-rail-wide" : ""))}
      </div>
      <div class="row b-rail-actions" hidden>${button("←", `data-rail-step="-1" aria-label="Cuộn trái: ${esc(name)}" aria-controls="${id}"`)}
        ${button("→", `data-rail-step="1" aria-label="Cuộn phải: ${esc(name)}" aria-controls="${id}"`)}</div>
    </div>`;
  }

  const railObserver = new ResizeObserver(entries => entries.forEach(({target}) => updateRail(target)));
  function updateRail(view) {
    const nav = view.nextElementSibling;
    const overflow = view.scrollWidth - view.clientWidth;
    nav.hidden = overflow < 2;
    for (const control of nav.querySelectorAll("button")) {
      const end = control.dataset.railStep === "1" ? view.scrollLeft >= overflow - 2 : view.scrollLeft < 2;
      control.setAttribute("aria-disabled", end);
    }
  }
  function refreshRails() {
    railObserver.disconnect();
    for (const view of main.querySelectorAll(".b-rail-view")) {
      railObserver.observe(view);
      view.onscroll = () => updateRail(view);
      if (view.offsetWidth) updateRail(view);
    }
  }
  function actionMenu(name, contents, side = "") {
    return `<details class="b-card-menu ${side}"><summary class="btn btn-secondary" aria-label="Tùy chọn cho ${esc(name)}">
      ${glyph("⋯")}</summary><div class="b-card-actions">${contents}</div></details>`;
  }
  document.addEventListener("click", event => {
    const step = event.target.closest("[data-rail-step]");
    if (step && step.getAttribute("aria-disabled") !== "true") {
      const view = document.getElementById(step.getAttribute("aria-controls"));
      view.scrollBy({ left: Number(step.dataset.railStep) * Math.max(120, view.clientWidth*.8) });
    }
    for (const menu of document.querySelectorAll(".b-card-menu[open]")) if (!menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener("keydown", event => {
    const menu = event.target.closest(".b-card-menu[open]");
    if (menu && event.key === "Escape") {
      event.preventDefault();
      menu.open = false;
      focus(menu.querySelector("summary"));
    }
  });

  function setupReview(name, scenarios, onChange, extra = "") {
    const options = Object.entries(scenarios);
    review.innerHTML = `<a href="index.html#batch-b">← Mục lục</a><strong>Lô B · ${name} · R2</strong>
      <label>Trạng thái ${select("scenario", options, true)}</label>${extra}
      <a href="batch-b-review.html">Gói duyệt</a>`;
    const selectBox = review.querySelector('[name="scenario"]');
    const fromUrl = B.fragment().get("demo") || B.params.get("state");
    selectBox.value = Object.hasOwn(scenarios, fromUrl) ? fromUrl : options[0][0];
    selectBox.addEventListener("change", () => onChange(selectBox.value, true));
    onChange(selectBox.value);
  }

  function renderShell() {
    const section = B.params.get("section");
    const home = screen === "m1" || screen === "m2";
    const nav = document.querySelector("#shell");
    nav.innerHTML = `<div class="frame">
      <a class="wordmark" href="${urls.home}">Yuum<span class="e">é</span></a>
      <nav class="main-nav" aria-label="Điều hướng chính">
        ${navLink("Trang chủ", urls.home, home)}
        ${navLink("Phim lẻ", `${urls.browse}?section=movies`, screen === "m3" && section === "movies")}
        ${navLink("Phim bộ", `${urls.browse}?section=series`, screen === "m3" && section === "series")}
        ${navLink("Anime", `${urls.browse}?section=anime`, screen === "m3" && section === "anime")}
        ${navLink("Bộ sưu tập", `${urls.home}#bo-suu-tap`, false)}
      </nav>
      <div class="header-end">
        <form class="search" role="search" id="search-form">
          ${glyph("⌕")}<label class="sr-only" for="b-search">Tìm kiếm phim</label>
          <input id="b-search" type="search" placeholder="Tìm kiếm phim..." required maxlength="100">
        </form>
        ${navLink("Thư viện", `${urls.library}#tab=mine`, screen === "m9")}
        <div class="b-account">
          ${button("Tài khoản " + glyph("⌄"), 'id="account-trigger" aria-haspopup="menu" aria-expanded="false" aria-controls="account-menu"')}
          <div class="b-account-list" id="account-menu" role="menu" aria-labelledby="account-trigger" hidden>
            <a class="nav-link" href="m11-settings.html" role="menuitem" tabindex="-1">Cài đặt</a>
            ${button("Đăng xuất", 'id="b-signout" role="menuitem" tabindex="-1"', "ghost")}
          </div>
        </div>
      </div></div>`;
    const account = nav.querySelector(".b-account");
    const trigger = account.querySelector("#account-trigger");
    const menu = account.querySelector("#account-menu");
    const items = [...menu.querySelectorAll("[role=menuitem]")];
    function accountMenu(opened, selected) {
      menu.hidden = !opened;
      trigger.setAttribute("aria-expanded", opened);
      if (opened) focus(items[selected ?? 0]);
    }
    trigger.onclick = () => accountMenu(menu.hidden);
    account.addEventListener("keydown", event => {
      const key = event.key;
      if (menu.hidden && ["ArrowDown", "ArrowUp"].includes(key)) {
        event.preventDefault();
        accountMenu(true, key === "ArrowUp" ? items.length - 1 : 0);
        return;
      }
      if (menu.hidden) return;
      if (key === "Escape" || key === "Tab") {
        if (key === "Escape") event.preventDefault();
        accountMenu(false);
        focus(trigger);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement);
      const step = key === "ArrowDown" ? 1 : -1;
      focus(items[key === "Home" ? 0 : key === "End" ? items.length - 1 : (index + step + items.length) % items.length]);
    });
    document.addEventListener("click", event => {
      if (!account.contains(event.target)) accountMenu(false);
    });
    nav.querySelector("#b-signout").onclick = () => {
      accountMenu(false);
      open(trigger, "Đăng xuất?", `<div class="row">${cancel("Ở lại")}${link("Đăng xuất", "m0-header.html#s5", "primary")}</div>`);
    };
    const search = nav.querySelector("#search-form");
    SearchDemo.attach(search, screen === "m2" ? "unstarted" : "", B.params.get("list") || B.fragment().get("list") || "");
    if (screen === "m3") search.querySelector("input").value = B.fragment().get("q") || "";
    new ResizeObserver(() => document.documentElement.style.setProperty("--b-header", `${nav.offsetHeight}px`)).observe(nav);
    document.querySelector("footer .frame").innerHTML = `<a href="index.html#batch-b" class="b-link">Mục lục mockup</a>
      <a href="batch-b-review.html" class="b-link">Gói duyệt Batch B</a><span class="muted">Dữ liệu minh họa · 15/12/2026</span>`;
  }

  let returnFocus;
  modal.addEventListener("close", () => {
    const target = returnFocus;
    returnFocus = null;
    modal.innerHTML = "";
    const element = typeof target === "function" ? target() : target?.isConnected ? target : main.querySelector("h1");
    if (!element) return;
    const bounds = element.getBoundingClientRect();
    const headerBottom = Math.max(0, document.querySelector("#shell").getBoundingClientRect().bottom);
    if (bounds.top < headerBottom || bounds.bottom > window.innerHeight) element.scrollIntoView({ block: "center" });
    focus(element, true);
  });
  modal.addEventListener("click", event => {
    if (event.target.closest("[data-dialog-close]")) modal.close();
  });
  modal.addEventListener("cancel", event => {
    if (modal.getAttribute("aria-busy") === "true") event.preventDefault();
  });
  function modalContent(title, contents) {
    modal.innerHTML = `<div class="b-modal-stack"><h2 id="b-dialog-title" tabindex="-1">${title}</h2>${contents}</div>`;
  }
  function open(trigger, title, contents) {
    returnFocus = trigger || (() => main.querySelector("h1"));
    modalContent(title, contents);
    if (!modal.open) modal.showModal();
    focus(modal.querySelector("[data-initial]") || modal.querySelector("h2"), true);
  }
  const cancel = (label = "Hủy") => button(label, "data-dialog-close");
  function say(message) { feedback.textContent = message; }
  function confirm(trigger, { title, message, accept, success, pending = false, failure = false, onSuccess, destructive = true }) {
    open(trigger, title, `<p>${message}</p><p class="b-modal-note" role="status"></p>
      <div class="row">${cancel()}${button(accept, "data-accept", destructive ? "danger" : "primary")}</div>`);
    const action = modal.querySelector("[data-accept]");
    const note = modal.querySelector("[role=status]");
    const cancelButton = modal.querySelector("[data-dialog-close]");
    focus(cancelButton);
    let fails = failure;
    action.onclick = () => {
      modal.setAttribute("aria-busy", "true");
      action.setAttribute("aria-disabled", "true");
      action.disabled = true;
      cancelButton.disabled = true;
      focus(modal.querySelector("h2"), true);
      note.classList.remove("b-error");
      note.textContent = "Đang lưu…";
      setTimeout(() => {
        modal.removeAttribute("aria-busy");
        action.removeAttribute("aria-disabled");
        action.disabled = false;
        cancelButton.disabled = false;
        if (fails) {
          fails = false;
          note.classList.add("b-error");
          note.textContent = "Không lưu được thay đổi. Bạn có thể thử lại.";
          action.textContent = "Thử lại";
          focus(action);
          return;
        }
        onSuccess?.();
        modal.close();
        say(success);
      }, 400);
    };
    if (pending || failure) action.click();
  }

  renderShell();
  return { screen, main, modal, review, button, link, art, glyph, heading, focus, option, select, titleMeta,
    state, tile, tiles, pagination, rail, refreshRails, actionMenu, setupReview, open, cancel, say, confirm };
})();
