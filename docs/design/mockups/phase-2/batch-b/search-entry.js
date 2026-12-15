"use strict";

// Local suggestions use the same navigation distinction as Sprint 7: a suggestion opens a title, submitting opens results.
const SearchDemo = (() => {
  const resultUrl = (q, fromList = "") => B.urls.browse + "#q=" + encodeURIComponent(q) +
    (fromList ? "&list=" + encodeURIComponent(fromList) : "");
  function attach(form, snapshot = "", fromList = "") {
    const input = form.querySelector('input[type="search"]');
    if (!input || !input.id) return;
    const popup = document.createElement("div");
    popup.className = "demo-suggestions";
    popup.hidden = true;
    popup.id = input.id + "-results";
    popup.setAttribute("role", "listbox");
    popup.setAttribute("aria-label", "Gợi ý phim");
    form.append(popup);
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-controls", popup.id);
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-autocomplete", "list");
    input.autocomplete = "off";
    let options = [];
    let index = -1;
    function close() {
      popup.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      index = -1;
    }
    function update() {
      const q = input.value.trim().toLocaleLowerCase("vi");
      if (!q) return close();
      const matches = B.titles.filter(item => item.name.toLocaleLowerCase("vi").includes(q)).slice(0, 5);
      const suffix = fromList ? (href => href + "&list=" + encodeURIComponent(fromList)) : (href => href);
      popup.innerHTML = matches.map(item => `<a role="option" tabindex="-1" aria-selected="false" href="${B.esc(suffix(B.titleUrl(item,snapshot)))}">${B.esc(item.name)}</a>`)
        .concat(`<a role="option" tabindex="-1" aria-selected="false" href="${B.esc(resultUrl(input.value.trim(),fromList))}">Xem tất cả kết quả</a>`).join("");
      options = [...popup.querySelectorAll("a")];
      options.forEach((a, i) => { a.id = input.id + "-option-" + i; });
      index = -1;
      popup.hidden = false;
      input.setAttribute("aria-expanded", "true");
      input.removeAttribute("aria-activedescendant");
    }
    input.addEventListener("input", event => { if (!event.isComposing) update(); });
    input.addEventListener("compositionend", update);
    input.addEventListener("keydown", event => {
      if (event.isComposing) return;
      if (event.key === "Escape" && !popup.hidden) { event.preventDefault(); close(); }
      if (!["ArrowDown","ArrowUp"].includes(event.key) || !input.value.trim()) return;
      event.preventDefault();
      if (popup.hidden) update();
      let delta = event.key === "ArrowDown" ? 1 : -1;
      if (index < 0) index = delta > 0 ? 0 : options.length - 1;
      else index = (index + delta + options.length) % options.length;
      options.forEach((a, i) => a.setAttribute("aria-selected", i === index));
      input.setAttribute("aria-activedescendant", options[index].id);
      options[index].scrollIntoView({ block: "nearest" });
    });
    popup.addEventListener("mousedown", event => { if (event.target.closest("a")) event.preventDefault(); });
    input.addEventListener("blur", event => { if (!form.contains(event.relatedTarget)) close(); });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (input.value.trim()) location.href = index >= 0 && !popup.hidden ? options[index].href : resultUrl(input.value.trim(), fromList);
    });
  }
  return { attach, resultUrl };
})();
