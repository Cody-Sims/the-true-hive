for (const header of document.querySelectorAll<HTMLElement>(
  "[data-inventory-navbar]",
)) {
  const toggle = header.querySelector<HTMLButtonElement>(
    "[data-inventory-menu-toggle]",
  );
  const navigation = header.querySelector<HTMLElement>("#inventory-navigation");
  if (!toggle || !navigation) continue;
  const sections = header.querySelector<HTMLElement>(
    "[data-inventory-sections]",
  );
  const breakpoint = Number(header.dataset["menuBreakpoint"]) || 900;
  const alertLabel = toggle.dataset["alertLabel"];
  const mobile = window.matchMedia(`(max-width: ${breakpoint}px)`);
  let open = false;
  const setOpen = (next: boolean) => {
    open = mobile.matches && next;
    toggle.hidden = !mobile.matches;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute(
      "aria-label",
      open
        ? "Close inventory navigation"
        : alertLabel
          ? `Menu, open inventory navigation, ${alertLabel}`
          : "Menu, open inventory navigation",
    );
    toggle.querySelector("[data-inventory-menu-label]")!.textContent = open
      ? "Close"
      : "Menu";
    navigation.hidden = mobile.matches && !open;
    header.toggleAttribute("data-menu-open", open);
    if (open)
      for (const account of header.querySelectorAll<HTMLDetailsElement>(
        "[data-inventory-account]",
      ))
        account.open = false;
  };
  toggle.addEventListener("click", () => setOpen(!open));
  for (const menu of [navigation, sections])
    menu?.addEventListener("click", (event) => {
      if ((event.target as Element).closest("a")) setOpen(false);
    });
  document.addEventListener("pointerdown", (event) => {
    if (
      event.target instanceof Node &&
      !navigation.contains(event.target) &&
      !sections?.contains(event.target) &&
      !toggle.contains(event.target)
    )
      setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open) return;
    setOpen(false);
    toggle.focus();
  });
  mobile.addEventListener("change", () => setOpen(false));
  setOpen(false);
}

const stickyHeader = document.querySelector<HTMLElement>(
  "[data-inventory-navbar]",
);
if (stickyHeader) {
  const publishHeight = () =>
    document.documentElement.style.setProperty(
      "--inventory-header-height",
      `${stickyHeader.getBoundingClientRect().height}px`,
    );
  publishHeight();
  new ResizeObserver(publishHeight).observe(stickyHeader);
}

const subnav = document.querySelector<HTMLElement>(".workspace-subnav");
if (subnav) {
  let frame = 0;
  const measure = () => {
    frame = 0;
    const box = subnav.getBoundingClientRect();
    // Zero height means the bar is not pinned (desktop): keep the last value.
    if (box.height > 0)
      document.documentElement.style.setProperty(
        "--inventory-subnav-height",
        `${box.height}px`,
      );
    subnav.toggleAttribute("data-stuck", box.height > 0 && box.top <= 0.5);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  window.addEventListener("scroll", schedule, { passive: true });
  new ResizeObserver(schedule).observe(subnav);
  measure();
}

if (window.matchMedia("(max-width: 40rem)").matches)
  for (const details of document.querySelectorAll<HTMLDetailsElement>(
    "details[data-collapse-on-phone]",
  ))
    details.open = false;

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const centerTab = (
  tabs: HTMLElement,
  tab: HTMLElement,
  requested: ScrollBehavior,
) => {
  if (tabs.scrollWidth <= tabs.clientWidth) return;
  const behavior = reducedMotion.matches ? "instant" : requested;
  const offset =
    tab.getBoundingClientRect().left - tabs.getBoundingClientRect().left;
  tabs.scrollTo({
    left: tabs.scrollLeft + offset - (tabs.clientWidth - tab.offsetWidth) / 2,
    behavior,
  });
};

const watchFade = (scroller: HTMLElement, host: HTMLElement = scroller) => {
  const update = () => {
    const max = scroller.scrollWidth - scroller.clientWidth;
    const start = max > 1 && scroller.scrollLeft > 1;
    const end = max > 1 && scroller.scrollLeft < max - 1;
    host.toggleAttribute("data-fade-start", start);
    host.toggleAttribute("data-fade-end", end);
    for (const cue of host.querySelectorAll<HTMLElement>("[data-cue]"))
      cue.style.opacity = (cue.dataset["cue"] === "start" ? start : end)
        ? "1"
        : "0";
  };
  scroller.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(scroller);
  update();
};

for (const tabs of document.querySelectorAll<HTMLElement>(".segmented-nav")) {
  const current = tabs.querySelector<HTMLElement>(
    '[aria-current], [aria-pressed="true"]',
  );
  if (current) centerTab(tabs, current, "instant");
  watchFade(tabs, tabs.closest<HTMLElement>("[data-workspace-tabs]") ?? tabs);
}

for (const chips of document.querySelectorAll<HTMLElement>(
  ".inventory-chips.is-scrollable",
)) {
  const current = chips.querySelector<HTMLElement>("[aria-current]");
  if (current) centerTab(chips, current, "instant");
  watchFade(chips);
}

for (const tabs of document.querySelectorAll<HTMLElement>(
  "[data-section-tabs]",
)) {
  const links = [...tabs.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
  const sections = links
    .map((link) => document.getElementById(link.hash.slice(1)))
    .filter((section): section is HTMLElement => !!section);
  if (!sections.length) continue;
  let frame = 0;
  let last: HTMLElement | undefined;
  const update = () => {
    frame = 0;
    let active = sections[0]!;
    for (const section of sections)
      if (section.getBoundingClientRect().top <= window.innerHeight * 0.35)
        active = section;
    if (active === last) return;
    last = active;
    for (const link of links) {
      const current = link.hash === `#${active.id}`;
      if (current) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
      if (current) centerTab(tabs, link, "smooth");
    }
  };
  window.addEventListener(
    "scroll",
    () => {
      if (!frame) frame = requestAnimationFrame(update);
    },
    { passive: true },
  );
  update();
}

for (const account of document.querySelectorAll<HTMLDetailsElement>(
  "[data-inventory-account]",
)) {
  const closeOutside = (event: Event) => {
    if (event.target instanceof Node && !account.contains(event.target))
      account.open = false;
  };
  document.addEventListener("pointerdown", closeOutside);
  document.addEventListener("focusin", closeOutside);
  account.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !account.open) return;
    event.preventDefault();
    account.open = false;
    account.querySelector<HTMLElement>("summary")?.focus();
  });
}

for (const jump of document.querySelectorAll<HTMLAnchorElement>(
  "a[data-jump-focus]",
)) {
  const target = document.getElementById(jump.dataset["jumpFocus"] ?? "");
  if (!target) {
    jump.closest("p")?.setAttribute("hidden", "");
    continue;
  }
  jump.addEventListener("click", (event) => {
    event.preventDefault();
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.style.scrollMarginTop = "6rem";
    target.scrollIntoView({
      behavior: reducedMotion.matches ? "instant" : "smooth",
      block: "start",
    });
    target.focus({ preventScroll: true });
    history.replaceState(null, "", `#${target.id}`);
  });
}
