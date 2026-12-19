// In-page navigation for /inventory/growth: section tabs move focus to the
// section heading, and the longevity tables start collapsed on phones.

const PHONE_QUERY = "(max-width: 40rem)";

function targetFor(hash: string): HTMLElement | null {
  if (hash.length < 2) return null;
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return null;
  }
}

function headingOf(target: HTMLElement): HTMLElement | null {
  return target.matches("h1, h2, h3, h4")
    ? target
    : target.querySelector<HTMLElement>("h2, h3");
}

function revealAndFocus(hash: string): void {
  const target = targetFor(hash);
  if (!target) return;
  const closed = target.closest<HTMLDetailsElement>("details:not([open])");
  if (closed) closed.open = true;
  const heading = headingOf(target);
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function collapseOnPhone(): void {
  if (!window.matchMedia(PHONE_QUERY).matches) return;
  const target = targetFor(window.location.hash);
  for (const details of document.querySelectorAll<HTMLDetailsElement>(
    "details[data-growth-collapsible]",
  )) {
    if (!target || !details.contains(target)) details.open = false;
  }
}

const host = document.querySelector("[data-growth-workspace]");
if (host) {
  collapseOnPhone();
  for (const link of host.querySelectorAll<HTMLAnchorElement>(
    "[data-growth-section-tabs] a[href^='#']",
  )) {
    link.addEventListener("click", () => {
      const hash = link.getAttribute("href") ?? "";
      // The browser scrolls to the anchor after this handler; focus follows it.
      window.requestAnimationFrame(() => revealAndFocus(hash));
    });
  }
  window.addEventListener("hashchange", () =>
    revealAndFocus(window.location.hash),
  );
  if (window.location.hash) revealAndFocus(window.location.hash);
}

// Mark the section tab for the heading currently in view.
const tabLinks = [
  ...document.querySelectorAll<HTMLAnchorElement>(
    "[data-growth-section-tabs] a[href^='#']",
  ),
];
function markCurrent(id: string): void {
  for (const link of tabLinks) {
    if (link.getAttribute("href") === `#${id}`)
      link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
if (host && tabLinks.length) {
  const ids = tabLinks.map((link) =>
    (link.getAttribute("href") ?? "").slice(1),
  );
  markCurrent(
    ids.includes(window.location.hash.slice(1))
      ? window.location.hash.slice(1)
      : (ids[0] ?? ""),
  );
  for (const link of tabLinks)
    link.addEventListener("click", () =>
      markCurrent((link.getAttribute("href") ?? "").slice(1)),
    );
  const visible = new Map<string, number>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting)
          visible.set(entry.target.id, entry.boundingClientRect.top);
        else visible.delete(entry.target.id);
      }
      // The section whose top is nearest the viewport top wins.
      const first = [...visible.entries()].sort((a, b) => a[1] - b[1])[0];
      if (first) markCurrent(first[0]);
    },
    { rootMargin: "-20% 0px -60% 0px" },
  );
  for (const id of ids) {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  }
}
