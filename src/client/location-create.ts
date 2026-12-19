import { slugifyKey } from "../domain/record-key.ts";

// "Add location" create flow: the disclosure sits at the top of the page, the
// location key is derived from the name, and a confirmed create offers the
// next step (the server-rendered list only refreshes on reload).

const ANCHOR = "new-location";

function disclosure(): HTMLDetailsElement | null {
  return document.querySelector<HTMLDetailsElement>(`details#${ANCHOR}`);
}

function openCreate(focus: boolean) {
  const details = disclosure();
  if (!details) return;
  details.open = true;
  details.scrollIntoView({ block: "start" });
  if (focus)
    details
      .querySelector<HTMLInputElement>("[data-location-name]")
      ?.focus({ preventScroll: true });
}

function initCreateForm(form: HTMLFormElement) {
  const name = form.querySelector<HTMLInputElement>("[data-location-name]");
  const key = form.querySelector<HTMLInputElement>("[data-location-key-input]");
  const keyDetails = form.querySelector<HTMLDetailsElement>(
    "[data-location-key-details]",
  );
  const created = form.querySelector<HTMLElement>("[data-location-created]");
  if (!name || !key) return;
  let keyEdited = false;
  keyDetails?.removeAttribute("open");
  name.addEventListener("input", () => {
    if (!keyEdited) key.value = slugifyKey(name.value);
  });
  key.addEventListener("input", () => {
    keyEdited = key.value !== "";
  });
  key.addEventListener("invalid", () => {
    if (keyDetails) keyDetails.open = true;
  });
  form.addEventListener("admin:phase", () => {
    if (form.dataset.phase !== "confirmed" || !created || !key.value) return;
    const open = document.createElement("a");
    open.href = `/inventory/locations/${encodeURIComponent(key.value)}`;
    open.textContent = `Open ${name.value || key.value}`;
    const list = document.createElement("a");
    list.href = "/inventory/locations";
    list.textContent = "Show all locations";
    created.replaceChildren("Location created. ", open, " · ", list);
    created.hidden = false;
  });
}

for (const form of document.querySelectorAll<HTMLFormElement>(
  'form[data-admin-form="location"][data-method="POST"]',
))
  initCreateForm(form);

if (disclosure()) {
  disclosure()!.addEventListener("toggle", () => {
    const details = disclosure();
    if (details?.open && !details.querySelector("input:focus, select:focus"))
      details
        .querySelector<HTMLInputElement>("[data-location-name]")
        ?.focus({ preventScroll: true });
  });
  if (location.hash === `#${ANCHOR}`) openCreate(true);
  window.addEventListener("hashchange", () => {
    if (location.hash === `#${ANCHOR}`) openCreate(true);
  });
  document.addEventListener("click", (event) => {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(`a[href="#${ANCHOR}"]`)
        : null;
    if (!link) return;
    event.preventDefault();
    history.replaceState(null, "", `#${ANCHOR}`);
    openCreate(true);
  });
}
