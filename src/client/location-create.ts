import { slugifyKey } from "../domain/record-key.ts";

const ANCHOR = "new-location";

function initCreateDialog(dialog: HTMLDialogElement) {
  const form = dialog.querySelector<HTMLFormElement>("form")!;
  const name = form.querySelector<HTMLInputElement>("[data-location-name]");
  const key = form.querySelector<HTMLInputElement>("[data-location-key-input]");
  const keyDetails = form.querySelector<HTMLDetailsElement>(
    "[data-location-key-details]",
  );
  const created = form.querySelector<HTMLElement>("[data-location-created]");
  const trigger = document.querySelector<HTMLButtonElement>(
    "[data-location-create]",
  )!;
  const dismiss = dialog.querySelector<HTMLButtonElement>(
    "[data-location-dismiss]",
  )!;
  const body = dialog.querySelector<HTMLElement>(".location-dialog-body")!;
  const status = form.querySelector<HTMLElement>("[data-admin-status]")!;
  if (!name || !key) return;
  let keyEdited = false;
  keyDetails?.removeAttribute("open");

  function locked() {
    return (
      form.dataset.phase === "pending" || form.dataset.phase === "uncertain"
    );
  }

  function openCreate() {
    if (dialog.open) return;
    dialog.showModal();
    body.scrollTop = 0;
    (name!.disabled ||
    form.dataset.phase === "confirmed" ||
    form.dataset.phase === "conflict"
      ? dismiss
      : name!
    ).focus({ preventScroll: true });
  }

  function closeCreate() {
    if (locked()) return;
    // Keep confirmed receipts and verified-conflict recovery attached to the form.
    if (!form.dataset.phase || form.dataset.phase === "idle") {
      form.reset();
      keyEdited = false;
      keyDetails?.removeAttribute("open");
      status.textContent = "";
      const errors = form.querySelector("[data-admin-errors]");
      errors?.replaceChildren();
      errors?.setAttribute("hidden", "");
      for (const field of form.querySelectorAll("[aria-invalid]"))
        field.removeAttribute("aria-invalid");
    }
    if (location.hash === `#${ANCHOR}`)
      history.replaceState(
        history.state,
        "",
        `${location.pathname}${location.search}`,
      );
    dialog.close();
    trigger.focus({ preventScroll: true });
  }

  trigger.addEventListener("click", openCreate);
  dismiss.addEventListener("click", closeCreate);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeCreate();
  });
  function openFromHash() {
    if (location.hash === `#${ANCHOR}`) openCreate();
  }
  window.addEventListener("hashchange", openFromHash);
  openFromHash();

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
    dismiss.disabled = locked();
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

const dialog = document.querySelector<HTMLDialogElement>(`dialog#${ANCHOR}`);
if (dialog) initCreateDialog(dialog);
