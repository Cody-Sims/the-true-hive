/** Parses a dollar string such as "4.50", "$12", ".5" into integer cents, or null when invalid. */
export function parseDollarsToCents(input: string): number | null {
  const text = input
    .trim()
    .replace(/^\$\s*/, "")
    .replaceAll(",", "");
  const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(text);
  if (!match || (!match[1] && !match[2])) return null;
  const cents =
    Number(match[1] || "0") * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Formats integer cents as a plain dollar string like "4.50" (no currency symbol). */
export function formatCentsAsDollars(cents: number): string {
  const whole = Math.trunc(cents / 100);
  return `${whole}.${String(cents % 100).padStart(2, "0")}`;
}

export function formatCentsAsCurrency(cents: number): string {
  return `$${formatCentsAsDollars(cents)}`;
}

const initialized = new WeakSet<Document>();

/**
 * Pairs each visible dollar input with a hidden cents field (name stays
 * `priceMinor`), so the saved value is always integer cents.
 */
export function initMoneyInputs(root: Document = document) {
  if (initialized.has(root)) return;
  initialized.add(root);
  const part = <T extends HTMLElement>(
    display: HTMLInputElement,
    selector: string,
  ) =>
    display.closest("[data-money-field]")?.querySelector<T>(selector) ?? null;
  const update = (display: HTMLInputElement) => {
    const hidden = part<HTMLInputElement>(display, "[data-money-cents]");
    const note = part<HTMLElement>(display, "[data-money-echo]");
    if (!hidden) return;
    const raw = display.value.trim();
    const parsed = raw ? parseDollarsToCents(raw) : null;
    hidden.value = parsed === null ? "" : String(parsed);
    display.setCustomValidity(
      raw && parsed === null
        ? "Enter a price in dollars, such as 4.50 (up to two decimals)."
        : "",
    );
    if (note)
      note.textContent =
        parsed === null
          ? raw
            ? "Not a valid dollar amount."
            : ""
          : `Saves as ${formatCentsAsCurrency(parsed)}`;
  };
  // Restored drafts and resets write the hidden cents directly; reflect them.
  const syncFromCents = () => {
    for (const display of root.querySelectorAll<HTMLInputElement>(
      "[data-money-display]",
    )) {
      const hidden = part<HTMLInputElement>(display, "[data-money-cents]");
      if (!hidden || root.activeElement === display) continue;
      const stored = /^\d+$/.test(hidden.value) ? Number(hidden.value) : null;
      const shown = display.value.trim()
        ? parseDollarsToCents(display.value)
        : null;
      if (stored !== shown && (stored !== null || hidden.value === "")) {
        display.value = stored === null ? "" : formatCentsAsDollars(stored);
        update(display);
      }
    }
  };
  root.addEventListener("input", (event) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.matches("[data-money-display]")
    )
      update(event.target);
  });
  root.addEventListener("focusin", syncFromCents);
  root.addEventListener("click", () => setTimeout(syncFromCents, 0));
  root.addEventListener("submit", syncFromCents, true);
  setTimeout(syncFromCents, 0);
  setTimeout(syncFromCents, 400);
}
