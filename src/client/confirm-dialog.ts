// Shared confirm dialog: a native <dialog> opened with showModal(), so focus is
// trapped, Escape cancels and the rest of the page is inert. Progressive hook:
//   <button data-confirm="Message" data-confirm-title="Title"
//           data-confirm-label="Pause" data-confirm-tone="danger">
//   <form data-confirm="..." data-confirm-when-unchecked="fieldName"
//         data-confirm-when-checked="fieldName">  (ask only in that state)
// Without JS the action simply runs unconfirmed, as it did before.

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
  returnFocus?: HTMLElement | null;
}

let dialog: HTMLDialogElement | null = null;
let pending: Promise<boolean> | null = null;

function build(): HTMLDialogElement {
  const root = document.createElement("dialog");
  root.className = "confirm-dialog";
  root.setAttribute("data-confirm-dialog", "");
  root.setAttribute("aria-labelledby", "confirm-dialog-title");
  root.setAttribute("aria-describedby", "confirm-dialog-body");
  const panel = document.createElement("div");
  panel.className = "confirm-dialog-panel";
  const title = document.createElement("h2");
  title.id = "confirm-dialog-title";
  title.setAttribute("data-confirm-title-text", "");
  const body = document.createElement("p");
  body.id = "confirm-dialog-body";
  body.setAttribute("data-confirm-body", "");
  const actions = document.createElement("div");
  actions.className = "confirm-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "inventory-btn";
  cancel.dataset.variant = "secondary";
  cancel.setAttribute("data-confirm-cancel", "");
  const accept = document.createElement("button");
  accept.type = "button";
  accept.className = "inventory-btn";
  accept.setAttribute("data-confirm-accept", "");
  actions.append(cancel, accept);
  panel.append(title, body, actions);
  root.append(panel);
  document.body.append(root);
  return root;
}

function part<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  return root.querySelector<T>(selector)!;
}

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  if (pending) return pending;
  const opener =
    options.returnFocus ??
    (document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
  if (typeof HTMLDialogElement === "undefined") {
    return Promise.resolve(
      window.confirm(`${options.title}\n\n${options.message}`),
    );
  }
  dialog ??= document.querySelector("[data-confirm-dialog]") ?? build();
  const root = dialog;
  if (typeof root.showModal !== "function")
    return Promise.resolve(
      window.confirm(`${options.title}\n\n${options.message}`),
    );
  const danger = options.tone === "danger";
  root.dataset.tone = danger ? "danger" : "default";
  root.setAttribute("role", danger ? "alertdialog" : "dialog");
  part(root, "[data-confirm-title-text]").textContent = options.title;
  part(root, "[data-confirm-body]").textContent = options.message;
  const cancel = part<HTMLButtonElement>(root, "[data-confirm-cancel]");
  const accept = part<HTMLButtonElement>(root, "[data-confirm-accept]");
  cancel.textContent = options.cancelLabel ?? "Cancel";
  accept.textContent = options.confirmLabel ?? "Confirm";
  accept.dataset.variant = danger ? "danger" : "primary";

  pending = new Promise<boolean>((resolve) => {
    const finish = (result: boolean) => {
      cleanup();
      if (root.open) root.close();
      pending = null;
      if (opener?.isConnected) opener.focus();
      resolve(result);
    };
    const onCancelClick = () => finish(false);
    const onAcceptClick = () => finish(true);
    const onCancelEvent = (event: Event) => {
      event.preventDefault();
      finish(false);
    };
    const onBackdrop = (event: MouseEvent) => {
      if (event.target === root) finish(false);
    };
    const cleanup = () => {
      cancel.removeEventListener("click", onCancelClick);
      accept.removeEventListener("click", onAcceptClick);
      root.removeEventListener("cancel", onCancelEvent);
      root.removeEventListener("click", onBackdrop);
    };
    cancel.addEventListener("click", onCancelClick);
    accept.addEventListener("click", onAcceptClick);
    root.addEventListener("cancel", onCancelEvent);
    root.addEventListener("click", onBackdrop);
    root.showModal();
    // The safe choice always holds initial focus so a stray Enter never confirms.
    cancel.focus();
  });
  return pending;
}

function optionsFrom(source: HTMLElement, opener: HTMLElement): ConfirmOptions {
  const message = source.dataset.confirm ?? "";
  return {
    title: source.dataset.confirmTitle || "Are you sure?",
    message,
    confirmLabel: source.dataset.confirmLabel || "Confirm",
    cancelLabel: source.dataset.confirmCancel || "Cancel",
    tone: source.dataset.confirmTone === "danger" ? "danger" : "default",
    returnFocus: opener,
  };
}

function needsConfirm(source: HTMLElement): boolean {
  const unchecked = source.dataset.confirmWhenUnchecked;
  const checked = source.dataset.confirmWhenChecked;
  if (!unchecked && !checked) return true;
  const form =
    source instanceof HTMLFormElement ? source : source.closest("form");
  const state = (name: string) => {
    const input = form?.elements.namedItem(name);
    return input instanceof HTMLInputElement ? input.checked : null;
  };
  return (
    (unchecked !== undefined && state(unchecked) === false) ||
    (checked !== undefined && state(checked) === true)
  );
}

// A cancelled confirm puts the checkbox back to its saved state, so the control
// never disagrees with what is stored.
function restoreSaved(form: HTMLFormElement) {
  const name = form.dataset.confirmRestore;
  const input = name ? form.elements.namedItem(name) : null;
  if (input instanceof HTMLInputElement) input.checked = input.defaultChecked;
}

let installed = false;
const approved = new WeakSet<HTMLElement>();

export function initConfirmHooks(): void {
  if (installed) return;
  installed = true;
  // After a verified save the new state is the saved state.
  document.addEventListener("admin:phase", (event) => {
    const form = event.target;
    if (
      form instanceof HTMLFormElement &&
      form.dataset.phase === "confirmed" &&
      form.dataset.confirmRestore
    ) {
      const input = form.elements.namedItem(form.dataset.confirmRestore);
      if (input instanceof HTMLInputElement)
        input.defaultChecked = input.checked;
    }
  });
  document.addEventListener(
    "click",
    (event) => {
      const origin = event.target instanceof Element ? event.target : null;
      const trigger = origin?.closest<HTMLElement>("[data-confirm]");
      if (!trigger || trigger instanceof HTMLFormElement) return;
      if (approved.has(trigger) || !needsConfirm(trigger)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void confirmDialog(optionsFrom(trigger, trigger)).then((ok) => {
        if (!ok) return;
        approved.add(trigger);
        trigger.click();
        approved.delete(trigger);
      });
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (
        !(form instanceof HTMLFormElement) ||
        !form.hasAttribute("data-confirm")
      )
        return;
      if (approved.has(form) || !needsConfirm(form)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const submitter = (event as SubmitEvent).submitter;
      const opener = submitter instanceof HTMLElement ? submitter : form;
      void confirmDialog(optionsFrom(form, opener)).then((ok) => {
        if (!ok) {
          restoreSaved(form);
          return;
        }
        approved.add(form);
        form.requestSubmit(
          submitter instanceof HTMLElement ? submitter : undefined,
        );
        approved.delete(form);
      });
    },
    true,
  );
}

initConfirmHooks();
