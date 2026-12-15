"use strict";

const Lists = (() => {
  const { modal, button, link, cancel, open, focus, say } = UI;
  const { esc, find, urls } = B;

  function sample() {
    return [
      { id: "anime", name: "Anime nhẹ nhàng", ids: ["wind", "autumn", "lantern", "window", "station", "cloud", "street"], updated: "12/12/2026" },
      { id: "weekend", name: "Cuối tuần xem cùng nhà", ids: ["river", "city", "sky", "light", "window", "cloud", "market", "hills", "side", "recap", "special", "alternate"], updated: "14/12/2026" },
      { id: "winter", name: "Xem lại mùa đông", ids: ["city", "autumn", "window", "harbor"], updated: "01/12/2026" }
    ];
  }

  const sorted = lists => [...lists].sort((a, b) => a.name.localeCompare(b.name, "vi", { sensitivity: "accent" }) || a.id.localeCompare(b.id));
  const clean = name => name.normalize("NFC").trim().replace(/\s+/gu, " ");
  const lower = name => name.toLocaleLowerCase("vi");
  function validate(raw, lists, list) {
    const name = clean(raw);
    if (!name || [...raw.normalize("NFC")].length > 100 || /[\p{Cc}\p{Cs}]/u.test(raw)) return "Nhập tên từ 1 đến 100 ký tự hợp lệ.";
    if (!list && lists.length >= 50) return "Bạn đã có 50 danh sách. Hãy xóa một danh sách để tạo thêm.";
    if (lists.some(item => item !== list && lower(item.name) === lower(name))) return "Tên này đã được dùng. Hãy chọn tên khác.";
    return "";
  }

  function nameFields(value = "") {
    return `<label class="b-field-label">Tên danh sách
      <input class="b-field" name="name" data-initial autocomplete="off" aria-describedby="list-name-hint list-name-error" value="${esc(value)}">
      </label><p class="b-quiet" id="list-name-hint">Tối đa 100 ký tự.</p>
      <p class="b-modal-note b-error" id="list-name-error" role="alert"></p>`;
  }

  function setNameError(form, message, invalid = true) {
    form.querySelector("#list-name-error").textContent = message;
    if (invalid && message) form.elements.name.setAttribute("aria-invalid", "true");
    else form.elements.name.removeAttribute("aria-invalid");
  }

  function task(notice, failure, onSuccess, onFailure) {
    const transitioning = modal.querySelectorAll("button, input");
    focus(modal.querySelector("h2"), true);
    for (const element of transitioning) element.disabled = true;
    modal.setAttribute("aria-busy", "true");
    notice.classList.remove("b-error");
    notice.textContent = "Đang lưu…";
    setTimeout(() => {
      for (const element of transitioning) element.disabled = false;
      modal.removeAttribute("aria-busy");
      if (failure) {
        notice.classList.add("b-error");
        notice.textContent = "Không lưu được thay đổi. Bạn có thể thử lại.";
        onFailure();
      } else onSuccess();
    }, 420);
  }

  function mutate(name, model, list) {
    if (list) {
      if (list.name !== name) list.updated = "15/12/2026";
      list.name = name;
      return list;
    }
    const entry = { id: `new-${model.next++}`, name, ids: [], updated: "15/12/2026" };
    model.lists.push(entry);
    return entry;
  }

  function nameDialog(trigger, model, list, mode, onSuccess, refresh) {
    const rename = !!list;
    const label = rename ? "Lưu tên" : "Tạo danh sách";
    open(trigger, rename ? "Đổi tên danh sách" : "Tạo danh sách riêng",
      `<form id="b-name-form">${nameFields(list?.name)}
        <p class="b-modal-note" role="status"></p>
        <div class="row">${cancel()}<button type="submit" class="btn btn-primary">${label}</button></div></form>`);
    const form = modal.querySelector("form");
    const submit = form.querySelector('button[type="submit"]');
    let fails = mode === "write-error" || mode === "rename-error";
    let uncertain = mode === "create-unknown";
    form.addEventListener("submit", event => {
      event.preventDefault();
      const error = validate(form.elements.name.value, model.lists, list);
      setNameError(form, error);
      if (error) return focus(form.elements.name);
      if (rename && mode === "stale") {
        modalContentStale(refresh);
        return;
      }
      const draft = clean(form.elements.name.value);
      if (uncertain) {
        uncertain = false;
        mutate(draft, model);
        modalContentStale(() => {
          refresh?.();
          say("Đã tải lại. Kiểm tra danh sách vừa tạo trước khi gửi lại.");
        }, "Chưa xác nhận được kết quả tạo. Hãy tải lại danh sách trước khi thử tạo lại.");
        return;
      }
      task(form.querySelector("[role=status]"), fails, () => {
        const entry = mutate(draft, model, list);
        onSuccess(entry);
        modal.close();
        say(rename ? "Đã đổi tên danh sách." : "Đã tạo danh sách.");
      }, () => {
        fails = false;
        submit.textContent = "Thử lại";
        focus(submit);
      });
    });
    if (["duplicate", "list-limit", "invalid", "write-error", "rename-error", "saving", "create-unknown"].includes(mode)) {
      form.elements.name.value = mode === "duplicate" ? "ANIME NHẸ NHÀNG" : mode === "invalid" ? "   " : "Phim xem vào cuối tuần";
      submit.click();
    }
  }

  function modalContentStale(onRefresh, message = "Danh sách không khả dụng.") {
    modal.querySelector(".b-modal-stack").innerHTML = `<h2 id="b-dialog-title" tabindex="-1">Không thể lưu thay đổi</h2>
      <p role="alert">${message}</p><div class="row">${cancel("Đóng")}${button("Tải lại danh sách", "data-refresh-list", "primary")}</div>`;
    modal.querySelector("[data-refresh-list]").onclick = () => {
      modal.close();
      onRefresh?.();
    };
    focus(modal.querySelector("h2"));
  }

  function membership(trigger, model, title, mode = "", { fromTitle = false, onChange, onRefresh } = {}) {
    const from = fromTitle ? `<a class="b-link" href="${urls.lists}">Đi tới Danh sách riêng →</a>` :
      `<a class="b-link" href="${B.titleUrl(title)}">Quay lại trang phim →</a>`;
    const createText = `<details id="quick-list"><summary>Tạo danh sách mới</summary>
      <form id="quick-name">${nameFields()}<button class="btn btn-primary" type="submit">Tạo danh sách</button></form></details>`;
    open(trigger, "Lưu vào danh sách riêng", `<p><strong>${esc(title.name)}</strong></p>
      <p class="b-quiet">Chỉ bạn có thể xem. Thay đổi được lưu theo từng danh sách.</p>
      <div class="b-membership"></div><p class="b-modal-note" role="status"></p>${createText}<div class="spread">${from}${cancel("Đóng")}</div>`);
    const options = modal.querySelector(".b-membership");
    const note = modal.querySelector("[role=status]");
    const quick = modal.querySelector("#quick-name");
    const summary = modal.querySelector("#quick-list");
    let fails = mode === "item-error" || mode === "remove-error";
    if (mode === "item-limit") {
      const full = sorted(model.lists).find(list => !list.ids.includes(title.id));
      if (full) full.quotaTotal = 1000;
    }

    function showOptions() {
      options.innerHTML = sorted(model.lists).map(list => `<label><input type="checkbox" data-list="${list.id}"
        ${list.ids.includes(title.id) ? "checked" : ""}><span>${esc(list.name)}</span></label>`).join("") ||
        '<p class="b-quiet">Bạn chưa có danh sách riêng.</p>';
    }

    function applyOption(input, desired) {
      const list = model.lists.find(item => item.id === input.dataset.list);
      const exists = list?.ids.includes(title.id);
      if (!list || mode === "stale") {
        modalContentStale(onRefresh);
        return;
      }
      if (mode === "title-gone" || !find(title.id)) {
        modalContentStale(onRefresh, "Phim không khả dụng.");
        return;
      }
      if (desired && !exists && (list.quotaTotal ?? list.ids.length) >= 1000) {
        note.classList.add("b-error");
        note.textContent = "Danh sách đã đạt giới hạn 1.000 phim. Hãy bỏ một phim đang hiển thị rồi thử lại.";
        input.checked = false;
        return;
      }
      input.checked = exists;
      modal.querySelector("[data-retry-item]")?.remove();
      task(note, fails, () => {
        if (desired !== exists) {
          list.ids = desired ? [title.id, ...list.ids] : list.ids.filter(id => id !== title.id);
          list.updated = "15/12/2026";
          if (list.quotaTotal !== undefined) list.quotaTotal += desired ? 1 : -1;
        }
        input.checked = desired;
        note.textContent = desired ? "Đã lưu phim vào danh sách." : "Đã bỏ phim khỏi danh sách.";
        onChange?.();
        focus(input, true);
      }, () => {
        fails = false;
        note.insertAdjacentHTML("afterend", button("Thử lại", "data-retry-item"));
        const retry = modal.querySelector("[data-retry-item]");
        retry.onclick = () => applyOption(input, desired);
        focus(retry);
      });
    }
    showOptions();
    options.addEventListener("change", event => {
      if (event.target.matches("[data-list]")) applyOption(event.target, event.target.checked);
    });
    quick.addEventListener("submit", event => {
      event.preventDefault();
      const error = validate(quick.elements.name.value, model.lists, null);
      setNameError(quick, error);
      if (error) return focus(quick.elements.name);
      const name = clean(quick.elements.name.value);
      modal.querySelector("[data-retry-item]")?.remove();
      task(note, false, () => {
        const created = mutate(name, model);
        showOptions();
        summary.open = false;
        quick.reset();
        note.textContent = "Đã tạo danh sách. Đánh dấu danh sách nếu bạn muốn lưu phim.";
        focus(options.querySelector(`[data-list="${created.id}"]`));
        onChange?.();
      }, () => {});
    });
    if (["item-error", "item-limit", "stale", "title-gone", "remove-error"].includes(mode)) {
      const selected = mode === "remove-error" ? options.querySelector(":checked") : options.querySelector("input:not(:checked)");
      selected?.click();
    }
    if (mode === "quick") {
      summary.open = true;
      focus(quick.elements.name);
    }
  }

  return { sample, sorted, nameDialog, membership, modalContentStale };
})();
