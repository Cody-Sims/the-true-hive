// FilterBar collapse.
// The server renders the panel open so it works without JavaScript; on phones
// it collapses unless a filter is active or the person opened it.
var phone = window.matchMedia("(max-width: 40rem)");

function syncFilterBars() {
  document.querySelectorAll("[data-filter-bar]").forEach(function (bar) {
    var panel = bar.querySelector("details.inventory-filterbar-panel");
    if (!panel) return;
    if (!phone.matches) panel.setAttribute("open", "");
    else if (
      bar.hasAttribute("data-collapse-phone") &&
      !bar.hasAttribute("data-filter-active") &&
      !panel.hasAttribute("data-touched")
    )
      panel.removeAttribute("open");
  });
}

document
  .querySelectorAll("details.inventory-filterbar-panel")
  .forEach(function (panel) {
    if (panel.hasAttribute("data-filter-bar-ready")) return;
    panel.setAttribute("data-filter-bar-ready", "");
    panel.addEventListener("toggle", function () {
      if (phone.matches) panel.setAttribute("data-touched", "true");
    });
  });
phone.addEventListener("change", syncFilterBars);
syncFilterBars();
