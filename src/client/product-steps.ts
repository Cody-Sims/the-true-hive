export function setupProductSteps(form: HTMLFormElement) {
  const nav = form.querySelector<HTMLElement>("[data-workbench-sections]");
  const pager = form.querySelector<HTMLElement>("[data-workbench-pagination]");
  const back = pager?.querySelector<HTMLAnchorElement>("[data-workbench-back]");
  const next = pager?.querySelector<HTMLAnchorElement>("[data-workbench-next]");
  if (!nav || !pager || !back || !next) return;

  const steps = [
    ...nav.querySelectorAll<HTMLAnchorElement>('a[href^="#"]'),
  ].flatMap((link) => {
    const section = form.querySelector<HTMLElement>(link.hash);
    const heading = section?.querySelector<HTMLHeadingElement>("h2");
    return section && heading ? [{ link, section, heading }] : [];
  });
  if (!steps.length) return;

  let active = -1;
  const linkedStep = (hash: string) =>
    steps.findIndex(
      ({ link, heading }) => link.hash === hash || `#${heading.id}` === hash,
    );
  const setDirection = (
    link: HTMLAnchorElement,
    label: string,
    index: number,
  ) => {
    const step = steps[index];
    link.hidden = !step;
    if (!step) {
      link.removeAttribute("href");
      return;
    }
    link.href = step.link.hash;
    link.querySelector("span:not([aria-hidden])")!.textContent =
      `${label}: ${step.heading.textContent!.trim()}`;
  };
  const show = (index: number, focus = false) => {
    const step = steps[index];
    if (!step) return;
    if (active !== index) {
      active = index;
      form.dataset.activeProductSection = step.section.id;
      for (const [position, { section, link }] of steps.entries()) {
        section.hidden = position !== index;
        if (position === index) link.setAttribute("aria-current", "step");
        else link.removeAttribute("aria-current");
      }
      setDirection(back, "Back", index - 1);
      setDirection(next, "Next", index + 1);
      if (nav.scrollWidth > nav.clientWidth)
        nav.scrollLeft +=
          step.link.getBoundingClientRect().left -
          nav.getBoundingClientRect().left -
          (nav.clientWidth - step.link.offsetWidth) / 2;
    }
    if (focus) {
      step.heading.focus({ preventScroll: true });
      step.section.scrollIntoView({ block: "start", behavior: "instant" });
    }
  };

  for (const link of [...steps.map((step) => step.link), back, next])
    link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const index = linkedStep(link.hash);
      if (index < 0) return;
      event.preventDefault();
      if (location.hash !== link.hash)
        history.pushState(history.state, "", link.hash);
      show(index, true);
    });

  const followHash = () => {
    const index = location.hash ? linkedStep(location.hash) : 0;
    if (index >= 0 && index !== active) show(index, true);
  };
  window.addEventListener("hashchange", followHash);

  const initial = linkedStep(location.hash);
  show(Math.max(0, initial), initial >= 0);
  pager.hidden = false;

  return (target: Element) => {
    const index = steps.findIndex(({ section }) => section.contains(target));
    if (index < 0 || index === active) return;
    history.replaceState(history.state, "", steps[index]!.link.hash);
    show(index);
  };
}
