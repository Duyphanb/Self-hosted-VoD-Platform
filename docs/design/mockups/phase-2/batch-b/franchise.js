"use strict";

(() => {
  const { main, heading, link, button, state, art, focus, setupReview, say, tile, tiles } = UI;
  const { urls, roles, titleUrl } = B;
  const parts = B.titles.filter(t => t.franchise).sort((a,b) => a.franchise-b.franchise || a.id.localeCompare(b.id));
  const scenarios = {
    normal:"Thứ tự xem (mặc định)", release:"Thứ tự phát hành", loading:"Đang tải các phần",
    empty:"Loạt phim chưa có phần hiển thị", error:"Lỗi tải loạt phim", missing:"404 · không tồn tại", hidden:"404 · không khả dụng"
  };
  let variant;
  let order;

  function grid() {
    const items = order==="release" ? [...parts].sort((a,b)=>(a.year??Infinity)-(b.year??Infinity) ||
      a.franchise-b.franchise || a.id.localeCompare(b.id)) : parts;
    return tiles(items.map(part=>tile(part,{
      href:titleUrl(part), sub:[B.types[part.type],part.year].filter(Boolean).join(" · "),
      note:roles[part.role || "MAIN"], stamp:`<span class="b-poster-number" aria-label="Vị trí xem ${part.franchise}">${part.franchise}</span>`
    })));
  }

  function render() {
    if (["missing","hidden"].includes(variant)) {
      main.innerHTML=`${heading("Không tìm thấy loạt phim","franchise-heading",1)}
        ${state("empty","Loạt phim không khả dụng","Bạn có thể trở lại danh mục.",link("Duyệt phim",urls.browse,"primary"))}`;
      return;
    }
    if (variant==="loading" || variant==="error") {
      main.innerHTML=`${heading("Loạt phim","franchise-heading",1)}${variant==="loading" ? state("loading","Đang tải loạt phim…") :
        state("error","Không tải được loạt phim","",button("Thử lại","data-franchise-retry"))}`;
      return;
    }
    main.innerHTML=`<header class="b-hero b-franchise-hero">${art("autumn","b-hero-art")}
      <div class="b-hero-text"><p class="b-eyebrow">Loạt phim</p>${heading("Hành Trình Mùa Thu","franchise-heading",1)}
        <p>Những câu chuyện dọc tuyến đường sắt qua thung lũng, từ chuyến tàu đầu tiên đến những lần ghé qua sau đó.</p>
        <p class="b-quiet">${variant==="empty" ? "0" : parts.length} phần hiển thị</p></div></header>
      ${variant==="empty" ? state("empty","Chưa có phần phim nào","Các phần được công bố sẽ xuất hiện ở đây.",link("Duyệt phim",urls.browse)) :
        `<section class="b-section" aria-labelledby="parts-list"><div class="spread">${heading("Danh sách phần","parts-list")}
        <div class="row" role="group" aria-label="Thứ tự các phần">
          <button class="b-view-choice" type="button" data-order="viewing" aria-pressed="${order==="viewing"}">Thứ tự xem</button>
          <button class="b-view-choice" type="button" data-order="release" aria-pressed="${order==="release"}">Thứ tự phát hành</button>
        </div></div><p class="b-quiet">Số trên poster là vị trí theo thứ tự xem.</p><div id="franchise-results">${grid()}</div></section>`}`;
  }

  function setup(key) {
    variant=key;
    order=key==="release" ? "release" : "viewing";
    render();
  }
  main.addEventListener("click",event=>{
    const target=event.target.closest("button");
    if (target?.dataset.order) {
      order=target.dataset.order;
      for (const option of main.querySelectorAll("[data-order]")) option.setAttribute("aria-pressed",option===target);
      main.querySelector("#franchise-results").innerHTML=grid();
      say(order==="release" ? "Đã sắp xếp theo năm phát hành." : "Đã sắp xếp theo thứ tự xem.");
    }
    if (target?.hasAttribute("data-franchise-retry")) {
      setup("normal"); focus(main.querySelector("h1")); say("Đã tải lại loạt phim.");
    }
  });
  setupReview("M6 Loạt phim",scenarios,setup);
})();
