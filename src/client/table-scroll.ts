// DataTable scrollers are keyboard-focusable only while they can overflow, so
// a table that fits adds no tab stop.
document.querySelectorAll("[data-table-scroll]").forEach(function (scroller) {
  if (scroller.hasAttribute("data-table-scroll-ready")) return;
  scroller.setAttribute("data-table-scroll-ready", "");
  function update() {
    if (scroller.scrollWidth > scroller.clientWidth + 1) {
      scroller.setAttribute("tabindex", "0");
      scroller.setAttribute("role", "region");
      scroller.setAttribute(
        "aria-label",
        scroller.getAttribute("data-table-label") || "Scrollable table",
      );
    } else {
      scroller.removeAttribute("tabindex");
      scroller.removeAttribute("role");
      scroller.removeAttribute("aria-label");
    }
  }
  update();
  new ResizeObserver(update).observe(scroller);
});
