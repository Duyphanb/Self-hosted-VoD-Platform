"use strict";

(() => {
  const { urls, esc, find, titleUrl } = B;
  const { main, heading, state, button, link, focus, confirm, setupReview, pagination, say, tile, tiles, actionMenu } = UI;
  const scenarios = {
    normal: "Tổng quan", detail: "Chi tiết danh sách", "detail-menu": "Menu phim trong danh sách", "overview-menu": "Menu danh sách riêng", "detail-last": "Trang cuối danh sách", "detail-empty": "Danh sách chưa có phim",
    "item-hidden": "Danh sách sau khi một mục bị ẩn", loading: "Đang tải danh sách", "detail-loading": "Đang tải phim trong danh sách",
    empty: "Chưa có danh sách nào", error: "Lỗi tải danh sách", "detail-error": "Lỗi tải phim trong danh sách",
    create: "Tạo danh sách", rename: "Đổi tên", delete: "Xác nhận xóa", saving: "Đang tạo",
    save: "Hộp lưu từ trang phim", quick: "Tạo ngay trong hộp lưu", duplicate: "Tên bị trùng",
    invalid: "Tên không hợp lệ", "list-limit": "Giới hạn 50 danh sách", "item-limit": "Giới hạn 1.000 phim",
    "write-error": "Lỗi tạo danh sách", "create-unknown": "Chưa xác nhận kết quả tạo", "rename-error": "Lỗi đổi tên", "delete-error": "Lỗi xóa danh sách",
    "item-error": "Lỗi thêm phim", "remove-error": "Lỗi bỏ phim", "detail-remove-error": "Lỗi bỏ phim ở danh sách", "stale-list": "Danh sách cũ không khả dụng",
    "stale-save": "Danh sách đổi trong lúc lưu", "title-gone": "Phim không còn khả dụng"
  };
  const detailCases = ["detail", "detail-menu", "detail-last", "detail-empty", "item-hidden", "detail-loading", "detail-error", "detail-remove-error", "stale-list"];
  const size = 24;
  let model;
  let scenario;
  let demoKey=B.fragment().get("demo") || "";
  let id;
  let page;
  let returnButton;
  let removeFailure;
  const listEntry = () => model.lists.find(l => l.id === id);
  const nav = `<nav class="tabs b-library-nav" aria-label="Các mục thư viện">
    <a class="nav-link" href="${urls.library}#tab=mine">Phim của tôi</a><a class="nav-link" href="${urls.library}#tab=cw">Tiếp tục xem</a>
    <a class="nav-link" href="${urls.lists}" aria-current="page" data-overview>Danh sách riêng</a>
    <a class="nav-link" href="${urls.library}#tab=history">Lịch sử</a><a class="nav-link" href="${urls.library}#tab=rated">Đã đánh giá</a>
    <a class="nav-link" href="m10-stats.html">Thống kê</a></nav>`;

  function overview() {
    const create = button("Tạo danh sách", 'data-create aria-haspopup="dialog"', "primary");
    if (scenario === "loading") return state("loading", "Đang tải danh sách riêng…");
    if (scenario === "error") return state("error", "Không tải được danh sách riêng", "", button("Thử lại", "data-retry"));
    const collections = Lists.sorted(model.lists);
    if (!collections.length) return state("empty", "Chưa có danh sách riêng", "Tạo một danh sách để lưu các phim bạn muốn gom lại.", create);
    const cards = collections.map(list => `<li class="b-list-box">
      <a class="b-list-primary" href="${urls.lists}?list=${list.id}" data-detail="${list.id}">
        <span class="b-list-icon" aria-hidden="true">▤</span><h3>${esc(list.name)}</h3>
        <span class="b-quiet">${B.number(list.ids.length)} phim · cập nhật ${list.updated}</span></a>
      ${menuForList(list)}</li>`).join("");
    return `<div class="spread"><p class="b-quiet">${collections.length} / 50 danh sách · Chỉ bạn có thể xem</p>
       ${create}</div><ul class="b-lists" role="list">${cards}</ul>
       <p class="b-quiet">Bạn có thể lưu một phim vào nhiều danh sách.</p>`;
  }

  function menuForList(list) {
    return actionMenu(list.name,button("Đổi tên",`data-rename="${list.id}" aria-label="Đổi tên ${esc(list.name)}" aria-haspopup="dialog"`,"ghost") +
      button("Xóa danh sách",`data-delete="${list.id}" aria-label="Xóa ${esc(list.name)}" aria-haspopup="dialog"`,"ghost"));
  }

  function detail() {
    if (scenario==="detail-loading") return state("loading","Đang tải phim trong danh sách…");
    if (scenario==="detail-error") return state("error","Không tải được phim trong danh sách","",button("Thử lại","data-retry"));
    const list=listEntry();
    if (!list) return state("empty","Danh sách không khả dụng","Bạn có thể trở lại danh sách riêng hoặc tải lại.",button("Tải lại danh sách","data-refresh"));
    const last=Math.max(1,Math.ceil(list.ids.length/size));
    const offset=(page-1)*size;
    const items=list.ids.slice(offset,offset+size);
    const head=`<div class="spread">${heading(esc(list.name),"lists-section")}
      <div class="row">${link("+ Thêm phim vào danh sách riêng",urls.browse+"?list="+encodeURIComponent(list.id),"primary")}${menuForList(list)}</div></div>
      <div class="spread"><p class="b-quiet">${B.number(list.ids.length)} phim · Chỉ bạn có thể xem</p>
      ${items.length ? `<p class="b-quiet">${offset+1}–${offset+items.length} trong ${list.ids.length} phim</p>` : ""}</div>`;
    if (!items.length) return head+state("empty","Chưa có phim trong danh sách","Mở trang của một phim rồi chọn Lưu vào danh sách.");
    return head+tiles(items.map(itemId=>{
      const title=find(itemId);
      return tile(title,{
        href:titleUrl(title)+"&list="+encodeURIComponent(list.id),
        extra:actionMenu(title.name,button("Bỏ khỏi danh sách",`data-remove="${itemId}" aria-label="Bỏ ${esc(title.name)} khỏi danh sách"`,"ghost"))
      });
    }))+pagination(page,last);
  }

  function route(replace = false) {
    const hash=new URLSearchParams();
    if (demoKey) hash.set("demo",demoKey);
    hash.set("list",id || "");
    if (page>1) hash.set("page",page);
    const next="#"+hash.toString();
    if (location.hash!==next) history[replace ? "replaceState" : "pushState"](null,"",next);
  }

  function render(moveFocus = false, prefer) {
    main.innerHTML = `<header class="b-section">${heading("Thư viện của tôi", "library-heading", 1)}${nav}</header>
      <section class="b-section" aria-label="Danh sách riêng">
        ${id ? `<a class="b-link" href="${urls.lists}" data-overview>← Danh sách riêng</a>${detail()}` :
          heading("Danh sách riêng", "lists-section") + overview()}</section>`;
    if (["overview-menu","detail-menu"].includes(scenario)) {
      const example=main.querySelector(scenario==="detail-menu" ? ".b-tile .b-card-menu" : ".b-list-box .b-card-menu");
      if (example) example.open=true;
    }
    if (moveFocus) focus((prefer && main.querySelector(prefer)) || main.querySelector("#lists-section") || main.querySelector("h1"));
  }

  function recreateFocus() {
    return main.querySelector(returnButton || "#lists-section") || main.querySelector("#lists-section") || main.querySelector("h1");
  }

  function refresh() {
    say("");
    scenario = "normal";
    id = null;
    page = 1;
    render(true);
    say("Đã tải lại danh sách riêng.");
  }

  function startSave(trigger, mode) {
    returnButton = "#lists-section";
    const t = find(B.params.get("title")) || find("autumn");
    Lists.membership(trigger || recreateFocus, model, t, mode, { onChange: () => render(), onRefresh: refresh });
  }

  function deleteList(list, failure = false) {
    if (!list) return;
    returnButton = `.b-card-menu:has([data-delete="${list.id}"]) summary`;
    confirm(recreateFocus, {
      title: "Xóa danh sách riêng?", message: `Xóa <strong>${esc(list.name)}</strong> và các phim đã lưu trong danh sách này.
        Trạng thái xem, điểm và lịch sử của bạn vẫn được giữ.`,
      accept: "Xóa danh sách", success: "Đã xóa danh sách riêng.", failure,
      onSuccess() {
        model.lists = model.lists.filter(entry => entry !== list);
        id = null;
        page = 1;
        returnButton = "#lists-section";
        route();
        render();
      }
    });
  }

  function remove(idToRemove, trigger) {
    const list = listEntry();
    if (!list) return refresh();
    if (removeFailure) {
      removeFailure = false;
      const status = document.querySelector("#feedback");
      status.innerHTML = `Không bỏ được phim khỏi danh sách. ${button("Thử lại", `data-retry-remove="${idToRemove}"`)}`;
      status.querySelector("button").onclick = () => {
        if (listEntry() === list) remove(idToRemove);
      };
      focus(status.querySelector("button"));
      return;
    }
    if (trigger) trigger.disabled = true;
    say("Đang lưu…");
    setTimeout(() => {
      list.ids = list.ids.filter(id => id !== idToRemove);
      if (list.quotaTotal !== undefined) list.quotaTotal--;
      list.updated = "15/12/2026";
      if (listEntry() !== list) return;
      page = Math.min(page, Math.max(1, Math.ceil(list.ids.length / size)));
      route(true);
      render(true);
      say("Đã bỏ phim khỏi danh sách.");
    }, 350);
  }

  function configure(key, newDemo = false) {
    say("");
    scenario = key;
    if (newDemo) {
      demoKey=key;
      const fresh=new URLSearchParams({demo:key});
      history.replaceState(null,"","#"+fresh.toString());
    }
    removeFailure = key === "detail-remove-error";
    const locationState = B.fragment();
    const requestedId = locationState.get("list") ?? (newDemo ? null : B.params.get("list"));
    model = { lists: key === "empty" ? [] : Lists.sample(), next: 1 };
    if (key === "list-limit") for (let i = 1; model.lists.length < 50; i++) {
      model.lists.push({ id: "large-" + i, name: "Danh sách phim " + i, ids: [], updated: "15/12/2026" });
    }
    if (key === "detail-last") model.lists[0].ids.push(...B.catalogueMore.slice(0,23).map(item=>item.id));
    if (key === "detail-empty") model.lists[0].ids = [];
    if (key === "item-hidden") model.lists[0].ids = model.lists[0].ids.slice(1);
    const presetId = key === "stale-list" ? "missing" : detailCases.includes(key) ? "anime" : null;
    id = locationState.has("list") || key === "normal" ? requestedId || null : presetId;
    page = Number(locationState.get("page")) || (!locationState.has("list") && key === "detail-last" ? 2 : 1);
    const list = listEntry();
    if (list) page=Math.max(1,Math.min(page,Math.ceil(list.ids.length/size)));
    if ((detailCases.includes(key) || newDemo) && !locationState.has("list")) route(true);
    render();
    if (["save", "quick", "item-limit", "item-error", "remove-error", "stale-save", "title-gone"].includes(key)) {
      startSave(null, key === "stale-save" ? "stale" : key);
    }
    if (["create", "duplicate", "invalid", "list-limit", "write-error", "saving", "create-unknown"].includes(key)) {
      returnButton = "[data-create]";
      Lists.nameDialog(recreateFocus, model, null, key, () => render(), refresh);
    }
    if (["rename", "rename-error"].includes(key)) {
      returnButton = '[data-rename="anime"]';
      Lists.nameDialog(recreateFocus, model, model.lists[0], key, () => render(), refresh);
    }
    if (["delete", "delete-error"].includes(key)) deleteList(model.lists[0], key === "delete-error");
  }

  main.addEventListener("click", event => {
    const target = event.target.closest("button, a");
    if (!target) return;
    if (target.hasAttribute("data-overview") || target.dataset.detail) {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      say("");
      id = target.dataset.detail || null;
      scenario = "normal";
      page = 1;
      route();
      render(true);
    }
    if (target.dataset.page) {
      page = Number(target.dataset.page);
      route();
      render(true);
    }
    if (target.hasAttribute("data-retry")) {
      scenario = "normal";
      render(true);
      say("Đã tải lại.");
    }
    if (target.hasAttribute("data-refresh")) refresh();
    if (target.closest(".b-card-menu")) target.closest(".b-card-menu").open=false;
    if (target.dataset.remove) remove(target.dataset.remove, target);
    if (target.hasAttribute("data-create") || target.dataset.rename) {
      const list = model.lists.find(entry => entry.id === target.dataset.rename);
      returnButton = list ? `.b-card-menu:has([data-rename="${list.id}"]) summary` : "[data-create]";
      Lists.nameDialog(recreateFocus, model, list, "normal", () => render(), refresh);
    }
    if (target.dataset.delete) deleteList(model.lists.find(l => l.id === target.dataset.delete));
  });

  window.addEventListener("popstate",()=>{
    say("");
    const from=B.fragment();
    const selected=from.get("demo") || "";
    if (selected!==demoKey) {
      demoKey=selected;
      const entry=selected || B.params.get("state") || "normal";
      UI.review.querySelector("select").value=entry;
      configure(entry);
      return;
    }
    scenario="normal";
    id=(from.get("list") ?? B.params.get("list")) || null;
    page=Number(B.fragment().get("page")) || 1;
    render(true);
  });
  setupReview("M9 Danh sách riêng", scenarios, configure);
})();
