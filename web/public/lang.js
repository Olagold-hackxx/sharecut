// Runs before the page is drawn, so it never flashes in the wrong language.
// Chinese is the default. A choice is remembered, and a link can carry one (?lang=en).
(function () {
  var KEY = "sharecut.lang", root = document.documentElement, url = new URL(location.href);
  var asked = url.searchParams.get("lang");
  if (asked) {
    localStorage.setItem(KEY, asked === "en" ? "en" : "zh");
    url.searchParams.delete("lang");
    history.replaceState(null, "", url);
  }
  if (localStorage.getItem(KEY) === "en") {
    root.lang = "en";
    document.title = document.querySelector("title").dataset.en;
  }
  document.addEventListener("click", function (e) {
    if (!e.target.closest(".swap")) return;
    localStorage.setItem(KEY, root.lang === "en" ? "zh" : "en");
    location.reload();
  });
})();
