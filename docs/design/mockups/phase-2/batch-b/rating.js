"use strict";

// Shared fixture dialog for M4-A, M4-B, M5 and M8.
const Rating = (() => {
  const format = n => n.toLocaleString("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const parse = raw => {
    const match = /^(10|[1-9])(?:[.,](\d)(0*))?$/.exec(raw.trim());
    if (!match || (match[1] === "10" && Number(match[2]))) return null;
    return Number(match[1]) + Number(match[2] || 0) / 10;
  };
  function draftComment(value) {
    if (value === null) return "Bạn chấm phim này bao nhiêu điểm?";
    if (value === 10) return "Tuyệt phẩm trong lòng bạn! ♡";
    if (value >= 9) return "Một bộ phim đáng nhớ!";
    if (value >= 8) return "Hay quá, đáng xem lại nhỉ?";
    if (value >= 7) return "Khá thích bộ này nhỉ?";
    if (value >= 5) return "Cũng ổn áp!";
    return "Có vẻ không hợp gu rồi...";
  }

  let dialog;
  function open(trigger, initial, onCommit, mode = "") {
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "rating-dialog";
      dialog.setAttribute("aria-labelledby", "personal-score-heading");
      document.body.append(dialog);
    }
    if (dialog.open) return;
    dialog.innerHTML = `<form novalidate>
      <div>
        <div class="rating-heading">
          <h2 id="personal-score-heading">Điểm của tôi</h2><span class="rating-heart" aria-hidden="true">♡</span>
        </div>
        <p class="muted">Riêng tư, chỉ mình bạn biết.</p>
      </div>
      <div class="rating-draft">
        <p class="rating-comment"></p>
        <div class="rating-value">
          <label class="sr-only" for="personal-score">Điểm từ 1,0 đến 10,0</label>
          <input class="rating-input" id="personal-score" inputmode="decimal" placeholder="—" autocomplete="off"
            aria-describedby="personal-score-hint personal-score-error">
          <span class="muted">/10</span>
        </div>
        <p class="muted" id="personal-score-hint">8,5 hay 9,3? Nhập điểm theo ý bạn nhé!</p>
        <p id="personal-score-error" class="rating-error" role="alert"></p>
      </div>
      <div class="rating-quick" role="group" aria-labelledby="personal-score-quick">
        <p id="personal-score-quick" class="rating-quick-label"><span aria-hidden="true">⚡</span> Chấm nhanh</p>
        <div class="rating-presets">
          ${Array.from({length: 10}, (_, i) => `<button class="btn btn-secondary" type="button" data-preset="${i+1}" aria-pressed="false">${i+1}</button>`).join("")}
        </div>
      </div>
      <p class="rating-status" role="status"></p>
      <div class="rating-actions spread">
        ${initial != null ? '<button class="btn btn-ghost" type="button" data-rating-delete>Xóa điểm</button>' : "<span></span>"}
        <div class="row"><button class="btn btn-secondary" type="button" data-rating-cancel>Hủy</button>
          <button class="btn btn-primary" type="submit"><span aria-hidden="true">♡</span><span data-rating-submit-label>Lưu điểm</span></button></div>
      </div>
    </form>`;
    const form = dialog.firstElementChild;
    const input = form.querySelector("input");
    const submit = form.querySelector('[type="submit"]');
    const submitLabel = submit.querySelector("[data-rating-submit-label]");
    const comment = form.querySelector(".rating-comment");
    const notice = form.querySelector(".rating-status");
    const error = form.querySelector(".rating-error");
    const title = form.querySelector("h2");
    title.tabIndex = -1;
    let pending = false;
    let fail = mode === "failure";
    let operation = "save";
    input.value = mode === "invalid" ? "8,55" : initial == null ? "" : format(initial);
    function validate() {
      const rating = parse(input.value);
      const invalid = input.value.trim() !== "" && rating == null;
      input.setAttribute("aria-invalid", invalid);
      error.textContent = invalid ? "Nhập điểm từ 1,0 đến 10,0 theo bước 0,1." : "";
      comment.textContent = draftComment(rating);
      submit.disabled = pending || rating == null;
      for (const button of form.querySelectorAll("[data-preset]")) {
        button.setAttribute("aria-pressed", Number(button.dataset.preset) === rating);
      }
      return rating;
    }
    function commit(value, action) {
      if (pending) return;
      pending = true;
      operation = action;
      dialog.setAttribute("aria-busy", "true");
      title.focus({ preventScroll: true });
      const controls = [...form.querySelectorAll("input,button")];
      controls.forEach(node => { node.disabled = true; });
      notice.classList.remove("rating-error");
      notice.textContent = "Đang lưu…";
      setTimeout(() => {
        pending = false;
        dialog.removeAttribute("aria-busy");
        if (!fail) {
          onCommit(value);
          dialog.close();
          return;
        }
        fail = false;
        controls.forEach(node => { node.disabled = false; });
        validate();
        const retry = action === "delete" ? form.querySelector("[data-rating-delete]") : submit;
        (action === "delete" ? retry : submitLabel).textContent = "Thử lại";
        notice.classList.add("rating-error");
        notice.textContent = initial == null ? "Chưa lưu được điểm. Bạn có thể thử lại." :
          "Chưa lưu được. Điểm đã lưu vẫn là " + format(initial) + ".";
        retry.focus();
      }, 360);
    }
    function editDraft() {
      if (operation === "save") {
        submitLabel.textContent = "Lưu điểm";
        notice.textContent = "";
      }
      validate();
    }

    form.addEventListener("input", editDraft);
    form.addEventListener("submit", event => {
      event.preventDefault();
      const value = validate();
      if (value !== null) commit(value, "save");
    });
    form.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.preset) {
        input.value = format(Number(button.dataset.preset));
        editDraft();
      }
      if (button.hasAttribute("data-rating-cancel")) dialog.close();
      if (button.hasAttribute("data-rating-delete")) commit(null, "delete");
    });
    dialog.oncancel = event => { if (pending) event.preventDefault(); };
    dialog.onclose = () => {
      if (trigger.isConnected && !trigger.closest("[hidden]")) trigger.focus();
      else {
        const destination = document.querySelector('[data-tab][aria-current="page"]') ||
          document.querySelector("[data-rating], h1[tabindex]");
        destination?.focus();
      }
    };
    validate();
    dialog.showModal();
    input.focus();
    input.select();
    if (mode === "failure") form.requestSubmit();
  }
  function bind(root) {
    root.addEventListener("click", event => {
      const trigger = event.target.closest("[data-rating-demo]");
      if (!trigger) return;
      const current = trigger.dataset.score ? Number(trigger.dataset.score) : null;
      open(trigger, current, value => {
        trigger.dataset.score = value ?? "";
        const label = trigger.querySelector("[data-score-label]");
        if (label) label.textContent = value == null ? "Chấm điểm" : format(value) + (trigger.hasAttribute("data-score-plain") ? "" : "/10");
        const key=trigger.dataset.scoreKey;
        if (key) {
          const panel=root.querySelector('[data-panel="rated"]');
          const titleLink=trigger.closest(".lrow")?.querySelector(".t-name");
          if (value!=null && panel && titleLink && !panel.querySelector(`[data-score-key="${key}"]`)) {
            const copy=panel.querySelector(".hrow").cloneNode(true);
            const rating=copy.querySelector("[data-rating-demo]");
            copy.hidden=false;
            copy.querySelector(".t-name").replaceWith(titleLink.cloneNode(true));
            copy.children[2].textContent="chấm 15/12/2026";
            rating.dataset.scoreKey=key;
            rating.dataset.scoreName=trigger.dataset.scoreName;
            panel.querySelector(".hrow").before(copy);
          }
          for (const other of root.querySelectorAll(`[data-score-key="${key}"]`)) {
            other.dataset.score=value ?? "";
            const text=other.querySelector("[data-score-label]");
            const name=other.dataset.scoreName;
            other.setAttribute("aria-label",value==null ? "Chấm điểm "+name : "Điểm của tôi cho "+name+": "+format(value));
            text.textContent=value==null ? "Chấm điểm" : format(value)+(other.hasAttribute("data-score-plain") ? "" : "/10");
            if (other.closest('[data-panel="rated"]')) other.closest(".hrow").hidden=value==null;
          }
        }
        const status = root.querySelector("#rating-feedback");
        if (status) status.textContent = value == null ? "Đã xóa điểm của tôi." : "Đã lưu điểm của tôi.";
      }, trigger.dataset.ratingDemo);
    });
  }
  document.addEventListener("DOMContentLoaded", () => bind(document));
  return { open, format, parse };
})();
