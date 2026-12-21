// QR cards page: live preview without a page reload, inline validation for the
// code field, and the Print button. Without JavaScript the form still submits as a
// normal GET and the browser's Print command still works.

const LIVE_REGIONS = [
  "code-field",
  "notices",
  "preview",
  "sheet-head",
  "sheet",
] as const;

function announce(root: Element, message: string): void {
  const status = root.querySelector<HTMLElement>("[data-print-card-status]");
  if (status) status.textContent = message;
}

function markCodeInvalid(form: HTMLFormElement, message: string): void {
  const input = form.querySelector<HTMLInputElement>("[data-card-code]");
  const error = form.querySelector<HTMLElement>("[data-card-code-error]");
  if (!input || !error) return;
  error.textContent = message;
  error.hidden = !message;
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
}

/** Validates the code field the way the server does; returns true when it is usable. */
function checkCode(form: HTMLFormElement): boolean {
  const input = form.querySelector<HTMLInputElement>("[data-card-code]");
  if (!input) return true;
  const isGeneral = new FormData(form).get("template") === "general";
  const pattern = isGeneral
    ? /^[A-Z0-9][A-Z0-9-]{2,31}$/i
    : /^[A-Z0-9][A-Z0-9-]{3,31}$/i;
  const value = input.value.trim();
  const valid = value === "" || pattern.test(value);
  const minimum = isGeneral ? 3 : 4;
  markCodeInvalid(
    form,
    valid
      ? ""
      : `Use ${minimum} to 32 letters, numbers or hyphens, starting with a letter or number.`,
  );
  return valid;
}

function cardsUrl(form: HTMLFormElement): URL {
  const url = new URL(form.action, window.location.href);
  url.search = "";
  for (const [key, value] of new FormData(form)) {
    if (typeof value === "string" && value.trim() !== "")
      url.searchParams.set(key, value.trim());
  }
  return url;
}

function swapRegion(fresh: Document, name: string): void {
  const current = document.querySelector(`[data-card-live="${name}"]`);
  const next = fresh.querySelector(`[data-card-live="${name}"]`);
  if (current && next) current.replaceWith(document.importNode(next, true));
}

function initCards(root: HTMLElement): void {
  const form = root.querySelector<HTMLFormElement>("form[data-card-form]");

  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "[data-print-cards]",
  )) {
    button.hidden = false;
    button.addEventListener("click", () => {
      const host = root.querySelector<HTMLElement>("[data-card-sheet-host]");
      if (host?.hasAttribute("data-qr-unavailable")) {
        announce(
          root,
          "The QR code needs a valid code. Enter one before printing.",
        );
        return;
      }
      announce(
        root,
        "Check US Letter paper, 100% scale and margins in print preview. Scan a printed card with your phone before you cut or hand them out.",
      );
      window.print();
    });
  }
  if (!form) return;

  let latest = 0;
  async function update(): Promise<void> {
    if (!form) return;
    if (!checkCode(form)) return;
    const url = cardsUrl(form);
    const request = ++latest;
    root.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "text/html" },
      });
      if (!response.ok) throw new Error(String(response.status));
      const fresh = new DOMParser().parseFromString(
        await response.text(),
        "text/html",
      );
      if (request !== latest) return;
      const active = document.activeElement;
      const activeId = active instanceof HTMLElement ? active.id : "";
      const selection =
        active instanceof HTMLInputElement
          ? ([active.selectionStart, active.selectionEnd] as const)
          : null;
      for (const name of LIVE_REGIONS) swapRegion(fresh, name);
      if (activeId && document.activeElement?.id !== activeId) {
        const restored = document.getElementById(activeId);
        restored?.focus();
        if (restored instanceof HTMLInputElement && selection)
          restored.setSelectionRange(
            selection[0] ?? null,
            selection[1] ?? null,
          );
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}`);
      const error = form.querySelector<HTMLElement>("[data-card-code-error]");
      const message =
        error && !error.hidden ? (error.textContent ?? "").trim() : "";
      announce(
        root,
        message ? `Preview updated. ${message}` : "Preview updated.",
      );
    } catch {
      // Fall back to a normal page load so the operator still gets the sheet.
      window.location.assign(url);
    } finally {
      if (request === latest) root.removeAttribute("aria-busy");
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void update();
  });
  form.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.matches("[data-card-code]")) {
      if (checkCode(form)) void update();
      return;
    }
    if (target.matches("input[name='template'], select, input[name='count']"))
      void update();
  });
  form.addEventListener("input", (event) => {
    const input = event.target;
    // Clear a stale message as soon as the text becomes usable.
    if (
      input instanceof HTMLInputElement &&
      input.matches("[data-card-code]") &&
      input.hasAttribute("aria-invalid") &&
      input.checkValidity()
    )
      markCodeInvalid(form, "");
  });
}

const workspace = document.querySelector<HTMLElement>(
  "[data-business-card-sheets]",
);
if (workspace) initCards(workspace);
