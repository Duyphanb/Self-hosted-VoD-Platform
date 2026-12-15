"use strict";

(() => {
  const { main, heading, button, select, focus, state, tile, tiles, pagination, setupReview, say, link } = UI;
  const { statuses, types, progress, titles, params, esc, decimal, fragment } = B;
  const genres = [...new Set(titles.flatMap(t => t.genres))].sort((a,b)=>a.localeCompare(b,"vi"));
  const section = params.get("section");
  const animeRoute = section === "anime";
  const preset = section === "movies" ? ["MOVIE"] : section === "series" ? Object.keys(types).filter(k => k !== "MOVIE") : [];
  const progressLabels = { NOT_STARTED:"Chưa xem", IN_PROGRESS:"Đang xem", COMPLETED_AVAILABLE:"Đã hoàn thành" };
  const sortChoices = [
    ["added","Mới thêm vào Yuumé"], ["release-desc","Năm phát hành mới nhất"], ["release-asc","Năm phát hành cũ nhất"],
    ["rating-desc","Điểm của tôi cao nhất"], ["rating-asc","Điểm của tôi thấp nhất"]
  ];
  const scenarios = {
    normal:"Bình thường", genres:"Menu thể loại đang mở", year:"Khoảng năm", advanced:"Nâng cao đang mở",
    "anime-or":"Anime bắt buộc + OR", many:"Nhiều trang · ellipsis", last:"Trang cuối", past:"Về trang cuối sau khi dữ liệu thay đổi",
    loading:"Đang tải kết quả", error:"Lỗi tải kết quả", empty:"Danh mục trống", nomatch:"Bộ lọc không khớp",
    coming:"Danh mục chỉ có phim Sắp có"
  };
  const size = 24;
  let scenario = "normal";
  let demoKey = fragment().get("demo") || "";
  let page = 1;
  let filters;
  let form;
  let results;
  let q = fragment().get("q")?.trim().slice(0,100) || "";
  const listContext = () => params.get("list") || fragment().get("list") || "";
  const defaults = () => ({
    type: [...preset], genre: [], genreMode: "AND", yearMode:"all", year:"", yearFrom:"", yearTo:"",
    progress:"", libraryStatus:[], ratingMin:"", ratingMax:"", unrated:false, sort:q ? "relevance" : "added"
  });
  const field = (label, control) => `<label class="b-field-label">${label}${control}</label>`;
  const input = (key, attrs = "") => `<input class="b-field" name="${key}" ${attrs}>`;
  const checks = (key, options, control = "checkbox") => `<div class="b-checks">${options.map(([value,label]) =>
    `<label><input type="${control}" name="${key}" value="${esc(value)}">${esc(label)}</label>`).join("")}</div>`;
  const box = (label, contents) => `<fieldset><legend>${label}</legend>${contents}</fieldset>`;
  const dropdown = (name,label,content) => `<details class="b-filter-menu" data-filter-menu="${name}">
    <summary class="b-field"><span>${label}</span><small data-pick-count="${name}">Tất cả</small></summary>
    <div class="b-filter-options" role="group" aria-label="${label}">${content}</div></details>`;

  function filterForm() {
    const year = 'type="number" min="1888" max="2100" step="1" inputmode="numeric"';
    const rating = 'inputmode="decimal" placeholder="1,0–10,0"';
    const order = q ? [["relevance","Độ liên quan"], ...sortChoices] : sortChoices;
    return `<form class="b-filter" id="browse-filters" aria-label="Bộ lọc phim" novalidate>
      <div class="b-basic-filters">
        ${dropdown("type","Loại phim",checks("type",Object.entries(types)))}
        ${dropdown("genre","Thể loại",field("Tìm thể loại",input("genreSearch",'type="search" autocomplete="off"')) +
          box("Ghép thể loại",checks("genreMode",[["AND","Khớp tất cả (AND)"],["OR","Khớp bất kỳ (OR)"]],"radio")) +
          checks("genre",genres.map(genre=>[genre,genre])))}
        <div class="stack b-year-filter">
          ${field("Năm phát hành",select("yearMode",[["all","Tất cả"],["single","Năm cụ thể"],["range","Khoảng năm"]]))}
          <div data-year="single" hidden>${field("Năm cụ thể",input("year",year))}</div>
          <div class="b-bounds" data-year="range" hidden>${field("Từ năm",input("yearFrom",year))}${field("Đến năm",input("yearTo",year))}</div>
        </div>
        ${dropdown("sort","Sắp xếp",checks("sort",order,"radio"))}
      </div>
      <details id="advanced"><summary>Bộ lọc nâng cao</summary>
        <div class="b-filter-advanced">
          <div>${field("Tiến độ xem",select("progress",[["","Tất cả"],...Object.entries(progressLabels)]))}
            <p class="b-quiet">Tính trên các tập xem được.</p></div>
          ${box("Trạng thái xem",checks("libraryStatus",Object.entries(statuses)))}
          ${box("Điểm của tôi",`<div class="b-bounds">${field("Từ điểm",input("ratingMin",rating))}${field("Đến điểm",input("ratingMax",rating))}</div>
             ${checks("unrated",[["true","Chưa chấm"]])}`)}
        </div>
      </details>
      <div class="spread b-filter-bottom"><p id="filter-error" class="b-error" role="alert"></p>
        <div class="row">${button("Xóa bộ lọc","data-clear","secondary")}
          <button class="btn btn-primary" type="submit">Áp dụng bộ lọc</button></div></div>
    </form>`;
  }

  const normalise = text => text.toLocaleLowerCase("vi").normalize("NFD").replace(/\p{M}/gu,"").replace(/đ/g,"d");
  function relevance(t) {
    const value = normalise(t.name);
    const alias = normalise(t.alt || "");
    const term = normalise(q);
    if (value === term || alias === term) return 3;
    if (value.startsWith(term) || alias.startsWith(term)) return 2;
    return value.includes(term) || alias.includes(term) ? 1 : 0;
  }

  function match(t) {
    const f = filters;
    if (q && !relevance(t)) return false;
    if ((animeRoute || scenario === "anime-or") && !t.genres.includes("Anime")) return false;
    if (f.type.length && !f.type.includes(t.type)) return false;
    if (f.genre.length && !f.genre[f.genreMode === "AND" ? "every" : "some"](g => t.genres.includes(g))) return false;
    if (f.year && t.year !== Number(f.year)) return false;
    if (f.yearFrom && (t.year == null || t.year < Number(f.yearFrom))) return false;
    if (f.yearTo && (t.year == null || t.year > Number(f.yearTo))) return false;
    if (f.progress && (!t.p || (t.progress || "NOT_STARTED") !== f.progress)) return false;
    if (f.libraryStatus.length && !f.libraryStatus.includes(t.status || "NONE")) return false;
    if (f.unrated && t.rating != null) return false;
    if (f.ratingMin && (t.rating == null || t.rating < Number(f.ratingMin))) return false;
    if (f.ratingMax && (t.rating == null || t.rating > Number(f.ratingMax))) return false;
    return true;
  }

  function catalogue() {
    if (scenario === "empty") return [];
    if (scenario === "coming") return titles.filter(t=>!t.p);
    return titles.concat(scenario === "many" ? B.catalogueMore : B.catalogueMore.slice(0,12));
  }
  function selected() {
    const result = catalogue().filter(match);
    if (filters.sort === "relevance") return result.sort((a,b)=>relevance(b)-relevance(a));
    const [category,direction] = filters.sort.split("-");
    if (!direction) return result;
    const key = category === "release" ? "year" : "rating";
    return result.sort((a,b) => {
      if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null) || a.id.localeCompare(b.id);
      return (direction === "desc" ? b[key]-a[key] : a[key]-b[key]) || a.id.localeCompare(b.id);
    });
  }

  function tags() {
    const f = filters;
    const fixed = f.type.length===preset.length && preset.every(key=>f.type.includes(key));
    return [
      ...(fixed ? [] : f.type.map(value=>["type",value,types[value]])),
      ...f.genre.map(value=>["genre",value,value]),
      ...(f.genre.length>1 && f.genreMode==="OR" ? [["genreMode","","Khớp bất kỳ (OR)"]] : []),
      ...(f.yearMode==="single" ? [["yearMode","","Năm "+f.year]] : f.yearMode==="range" ?
        [["yearMode","",[f.yearFrom ? "Từ "+f.yearFrom : "", f.yearTo ? "Đến "+f.yearTo : ""].filter(Boolean).join(" · ")]] : []),
      ...(f.progress ? [["progress","","Tiến độ · "+progressLabels[f.progress]]] : []),
      ...f.libraryStatus.map(value=>["libraryStatus",value,"Trạng thái · "+statuses[value]]),
      ...["ratingMin","ratingMax"].filter(key=>f[key]).map(key=>[key,"",`${key==="ratingMin" ? "Từ" : "Đến"} ${decimal(Number(f[key]))} điểm`]),
      ...(f.unrated ? [["unrated","","Chưa chấm"]] : [])
    ];
  }

  function persist(replace = false) {
    const hash = new URLSearchParams();
    hash.set("applied","1");
    if (demoKey) hash.set("demo",demoKey);
    if (q) hash.set("q",q);
    if (listContext()) hash.set("list",listContext());
    for (const [key,value] of Object.entries(filters)) {
      if (Array.isArray(value)) {
        for (const element of value) hash.append(key,element);
        if (key === "type" && !value.length && preset.length) hash.set("type","all");
      } else if (value && value !== defaults()[key]) hash.set(key,String(value));
    }
    if (page>1) hash.set("page",String(page));
    const href = "#"+hash.toString();
    if (location.hash === href || (!hash.size && !location.hash)) return;
    history[replace ? "replaceState" : "pushState"](null,"",href);
  }

  function render(moveFocus = false) {
    const all = selected();
    const last = Math.max(1,Math.ceil(all.length/size));
    if (page>last) { page=last; persist(true); say("Đã chuyển về trang cuối hiện có."); }
    const start = (page-1)*size;
    const pageItems = all.slice(start,start+size);
    const waiting = ["loading","error"].includes(scenario);
    const active = tags();
    let content;
    if (scenario==="loading") content=state("loading","Đang tải phim…");
    else if (scenario==="error") content=state("error","Không tải được danh mục","Bộ lọc của bạn vẫn được giữ.",button("Thử lại","data-retry"));
    else if (!catalogue().length) content=state("empty","Chưa có phim trong danh mục","Các phim đã công bố sẽ xuất hiện tại đây.",link("Về Trang chủ","m2-home-new.html?state=empty"));
    else if (!all.length) content=state("empty",q ? "Không tìm thấy phim khớp" : "Không có phim khớp bộ lọc","Thử bớt điều kiện.",button("Xóa bộ lọc","data-clear"));
    else content=tiles(pageItems.map(t=>tile(t,{
      href:B.titleUrl(t)+(listContext() ? "&list="+encodeURIComponent(listContext()) : "")
    }))) + pagination(page,last);
    results.innerHTML=`<div class="b-chips" role="group" aria-label="Bộ lọc đang áp dụng" ${!animeRoute && scenario!=="anime-or" && !active.length ? "hidden" : ""}>
      ${animeRoute || scenario==="anime-or" ? '<span class="badge">Anime bắt buộc</span>' : ""}
      ${active.map(([key,value,label])=>`<button type="button" class="b-chip" data-chip="${key}" data-value="${esc(value)}" aria-label="Xóa bộ lọc ${esc(label)}">${esc(label)} ×</button>`).join("")}</div>
      <div class="spread">${heading(waiting ? "Kết quả" : `${B.number(all.length)} phim`,"browse-results")}
      ${!waiting && all.length ? `<p class="b-quiet">${start+1}–${start+pageItems.length} trong ${all.length} phim</p>` : ""}</div>
      <div class="b-section" aria-busy="${scenario==="loading"}">${content}</div>`;
    if (moveFocus) focus(results.querySelector("h2"));
  }

  function syncDraft() {
    const mode=form.elements.yearMode.value;
    for (const el of form.querySelectorAll("[data-year]")) el.hidden=el.dataset.year!==mode;
    for (const key of ["ratingMin","ratingMax"]) form.elements[key].disabled=form.elements.unrated.checked;
    const order=form.querySelector('[name=sort]:checked');
    if(order) form.querySelector('[data-pick-count=sort]').textContent=order.closest("label").textContent.trim();
    for (const name of ["type","genre"]) {
      const count=form.querySelectorAll('[name="'+name+'"]:checked').length;
      form.querySelector('[data-pick-count="'+name+'"]').textContent=count ? count+" đã chọn" : "Tất cả";
    }
  }

  function setForm() {
    for (const element of form.elements) {
      if (!Object.hasOwn(filters,element.name)) continue;
      const value=filters[element.name];
      if (element.type==="checkbox") element.checked=Array.isArray(value) ? value.includes(element.value) : value;
      else if (element.type==="radio") element.checked=element.value===value;
      else element.value=element.name.startsWith("rating") ? value.replace(".",",") : value;
      element.removeAttribute("aria-invalid");
      element.removeAttribute("aria-describedby");
    }
    form.querySelector("#filter-error").textContent="";
    syncDraft();
  }

  function readForm(event) {
    event.preventDefault();
    const data=new FormData(form);
    const draft=defaults();
    for (const key of Object.keys(draft)) draft[key]=Array.isArray(draft[key]) ? data.getAll(key) :
      key==="unrated" ? data.has(key) : (data.get(key) ?? "").trim();
    if (draft.yearMode!=="single") draft.year="";
    if (draft.yearMode!=="range") draft.yearFrom=draft.yearTo="";
    function error(key,message) {
      const target=form.elements[key];
      target.closest("details")?.setAttribute("open","");
      target.setAttribute("aria-invalid","true");
      target.setAttribute("aria-describedby","filter-error");
      form.querySelector("#filter-error").textContent=message;
      focus(target);
    }
    for (const node of form.querySelectorAll("[aria-invalid]")) { node.removeAttribute("aria-invalid"); node.removeAttribute("aria-describedby"); }
    for (const key of draft.yearMode==="range" ? ["yearFrom","yearTo"] : draft.yearMode==="single" ? ["year"] : []) {
      if (!form.elements[key].validity.valid || (draft[key] && !/^\d{4}$/.test(draft[key])))
        return error(key,"Nhập năm nguyên từ 1888 đến 2100.");
    }
    if (draft.yearMode==="single" && !draft.year) return error("year","Nhập năm phát hành.");
    if (draft.yearMode==="range" && !draft.yearFrom && !draft.yearTo) return error("yearFrom","Nhập ít nhất một mốc năm.");
    if (draft.yearFrom && draft.yearTo && Number(draft.yearFrom)>Number(draft.yearTo)) return error("yearTo","Năm kết thúc phải từ năm bắt đầu trở đi.");
    for (const key of ["ratingMin","ratingMax"]) {
      if (!draft[key]) continue;
      draft[key]=draft[key].replace(",",".");
      if (!/^(?:[1-9](?:\.\d0*)?|10(?:\.0+)?)$/.test(draft[key])) return error(key,"Nhập điểm từ 1,0 đến 10,0 theo bước 0,1.");
    }
    if (draft.ratingMin && draft.ratingMax && Number(draft.ratingMin)>Number(draft.ratingMax)) return error("ratingMax","Điểm tối đa phải từ điểm tối thiểu trở lên.");
    filters=draft;
    for (const menu of form.querySelectorAll(".b-filter-menu[open]")) menu.open=false;
    form.querySelector("#filter-error").textContent="";
    page=1;
    if (["loading","error"].includes(scenario)) scenario="normal";
    persist();
    render(true);
  }

  function restore() {
    const from=fragment();
    q=from.get("q")?.trim().slice(0,100) || "";
    filters=defaults();
    const valid = {
      type:Object.keys(types), genre:genres, libraryStatus:Object.keys(statuses), genreMode:["AND","OR"],
      progress:Object.keys(progress), sort:sortChoices.map(([s])=>s).concat(q?["relevance"]:[]),
      yearMode:["single","range"], year:/^\d{4}$/,yearFrom:/^\d{4}$/,yearTo:/^\d{4}$/,
      ratingMin:/^(?:[1-9](?:\.\d0*)?|10(?:\.0+)?)$/,ratingMax:/^(?:[1-9](?:\.\d0*)?|10(?:\.0+)?)$/
    };
    for (const [key,choices] of Object.entries(valid)) {
      if (!from.has(key)) continue;
      const value=from.get(key);
      if (Array.isArray(filters[key])) filters[key]=from.getAll(key).filter(v=>choices.includes(v));
      else if (Array.isArray(choices) ? choices.includes(value) : choices.test(value)) filters[key]=value;
    }
    filters.unrated=from.get("unrated")==="true";
    page=Math.max(1,Number.parseInt(from.get("page"),10)||1);
  }

  function setup(key, fromHistory = false) {
    scenario=key;
    restore();
    if (!fromHistory && !fragment().has("applied") && !fragment().has("page") && !fragment().has("yearMode")) {
      if (key==="anime-or") Object.assign(filters,{genreMode:"OR",genre:["Phiêu lưu","Hài"]});
      if (key==="advanced") Object.assign(filters,{progress:"IN_PROGRESS",libraryStatus:["PAUSED","WATCHING"],ratingMin:"7.5",ratingMax:"9.4"});
      if (key==="nomatch") Object.assign(filters,{yearMode:"single",year:"1888"});
      if (key==="year") Object.assign(filters,{yearMode:"range",yearFrom:"2022",yearTo:"2025"});
      if (key==="many") page=4;
      if (["last","past"].includes(key)) page=Math.max(1,Math.ceil(selected().length/size))+(key==="past" ? 2 : 0);
      if (["advanced","anime-or","nomatch","year","many","last"].includes(key)) persist(true);
    }
    document.querySelector("#b-search").value=q;
    main.classList.add("b-browse");
    const name=q ? "Kết quả tìm kiếm" : animeRoute || key==="anime-or" ? "Anime" : "Duyệt phim";
    main.innerHTML=`<header class="b-section">${heading(name,"browse-title",1)}
      ${q ? `<p class="b-quiet">Từ khóa: <strong>${esc(q)}</strong></p>` : ""}
      ${listContext() ? `<a class="b-link" href="${B.urls.lists}?list=${encodeURIComponent(listContext())}">← Về danh sách riêng</a>` : ""}</header>
      ${filterForm()}<section class="b-section" id="results" aria-labelledby="browse-results"></section>`;
    form=main.querySelector("form");
    results=main.querySelector("#results");
    setForm();
    form.querySelector("#advanced").open=key==="advanced";
    form.querySelector('[data-filter-menu="genre"]').open=["genres","anime-or"].includes(key);
    form.addEventListener("submit",readForm);
    form.addEventListener("input",event=>{
      if (event.target.name!=="genreSearch") return;
      const term=normalise(event.target.value);
      for (const option of form.querySelectorAll('[name="genre"]')) option.closest("label").hidden=!normalise(option.value).includes(term);
    });
    form.addEventListener("change",event=>{
      const control=event.target;
      if (control.name==="libraryStatus" && control.checked) for (const checkbox of form.querySelectorAll('[name="libraryStatus"]')) {
        if ((control.value==="NONE")!==(checkbox.value==="NONE")) checkbox.checked=false;
      }
      if (control.name==="unrated" && control.checked) for (const key of ["ratingMin","ratingMax"]) form.elements[key].value="";
      syncDraft();
    });
    render(fromHistory);
  }

  main.addEventListener("keydown",event=>{
    const menu=event.target.closest(".b-filter-menu[open]");
    if (menu && event.key==="Escape") {
      event.preventDefault();
      menu.open=false;
      focus(menu.querySelector("summary"));
    }
  });
  main.addEventListener("click",event=>{
    const target=event.target.closest("button");
    if (!target) return;
    if (target.dataset.page) { page=Number(target.dataset.page); persist(); render(true); }
    if (target.hasAttribute("data-retry")) { scenario="normal"; render(true); say("Đã tải lại danh mục."); }
    if (target.hasAttribute("data-clear") || target.dataset.chip) {
      if (target.hasAttribute("data-clear")) filters={...defaults(),sort:filters.sort};
      else {
        const key=target.dataset.chip;
        const value=filters[key];
        filters[key]=Array.isArray(value) ? value.filter(item=>item!==target.dataset.value) : defaults()[key];
        if (key==="yearMode") filters.year=filters.yearFrom=filters.yearTo="";
      }
      setForm();
      page=1;
      persist();
      render(true);
    }
  });
  window.addEventListener("popstate",()=>{
    const selected=fragment().get("demo") || B.params.get("state") || "normal";
    demoKey=fragment().get("demo") || "";
    const key=Object.hasOwn(scenarios,selected) ? selected : "normal";
    UI.review.querySelector("select").value=key;
    setup(key,true);
  });
  setupReview("M3 Duyệt phim và tìm kiếm",scenarios,(key,newDemo)=>{
    if (newDemo) {
      demoKey=key;
      const fresh=new URLSearchParams({demo:key});
      if(q) fresh.set("q",q);
      if(listContext()) fresh.set("list",listContext());
      history.replaceState(null,"","#"+fresh.toString());
    }
    setup(key);
  });
})();
