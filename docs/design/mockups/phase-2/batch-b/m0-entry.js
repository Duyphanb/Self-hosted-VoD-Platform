document.querySelectorAll('form[role="search"]').forEach(form => {
  form.removeAttribute("onsubmit");
  SearchDemo.attach(form);
  const links = {
    "Yuumé":B.urls.home, "Trang chủ":B.urls.home, "Phim lẻ":B.urls.browse+"?section=movies",
    "Phim bộ":B.urls.browse+"?section=series", "Anime":B.urls.browse+"?section=anime",
    "Bộ sưu tập":B.urls.home+"#bo-suu-tap", "Thư viện":B.urls.library+"#tab=mine",
    "Cài đặt":"m11-settings.html", "Quản trị":"m13-admin-episodes.html"
  };
  for (const anchor of form.closest(".app-header").querySelectorAll("a")) {
    const route=links[anchor.textContent.trim()];
    if (route) anchor.href=route;
  }
});
