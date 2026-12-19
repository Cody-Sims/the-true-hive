import {
  formatCentsAsDollars,
  initMoneyInputs,
  parseDollarsToCents,
} from "../components/admin/money-input.ts";
import {
  parsePercentInput,
  parseUsdInput,
  percentToText,
} from "../domain/money-input.ts";

// Layer over the shared initMoneyInputs (src/components/admin/money-input.ts),
// which pairs each [data-money-display] input with its [data-money-cents] field.
// This adds what MoneyField needs on top: min/max, required, percent fields,
// field-specific error text and blur formatting. Listeners are registered
// after initMoneyInputs so they run after its own `input` handler.

initMoneyInputs();

interface Parts {
  field: HTMLElement;
  display: HTMLInputElement;
  cents: HTMLInputElement;
  percent: boolean;
}

function parts(field: HTMLElement): Parts | null {
  const display = field.querySelector<HTMLInputElement>("[data-money-display]");
  const cents = field.querySelector<HTMLInputElement>("[data-money-cents]");
  if (!display || !cents) return null;
  return {
    field,
    display,
    cents,
    percent: field.dataset.moneyKind === "percent",
  };
}

function parse(p: Parts) {
  const text = p.display.value.trim();
  if (!text) return { ok: true as const, value: null };
  const options: { label: string; min?: number; max?: number } = {
    label: p.field.dataset.moneyLabel ?? "a value",
  };
  if (p.field.dataset.moneyMin) options.min = Number(p.field.dataset.moneyMin);
  if (p.field.dataset.moneyMax) options.max = Number(p.field.dataset.moneyMax);
  return p.percent
    ? parsePercentInput(text, options)
    : parseUsdInput(text, options);
}

function show(p: Parts, message: string) {
  p.display.setCustomValidity(message);
  if (message) p.display.setAttribute("aria-invalid", "true");
  else p.display.removeAttribute("aria-invalid");
  p.field.dataset.invalid = message ? "true" : "false";
  const error = p.field.querySelector<HTMLElement>("[data-money-error]");
  if (error) {
    error.textContent = message;
    error.hidden = !message;
  }
}

/** Re-validates a field (and fixes the hidden cents value); true when valid. */
export function syncMoneyField(field: HTMLElement, report = false): boolean {
  const p = parts(field);
  if (!p) return true;
  const result = parse(p);
  if (result.ok) {
    p.cents.value = result.value === null ? "" : String(result.value);
    p.display.setCustomValidity("");
    if (report) show(p, "");
    return true;
  }
  // Mirror the shared parser so its focus-time resync never blanks the text.
  const raw = parseDollarsToCents(p.display.value);
  p.cents.value = raw === null ? "" : String(raw);
  p.display.setCustomValidity(result.error);
  if (report) show(p, result.error);
  return false;
}

function normalise(p: Parts) {
  if (p.cents.value === "") return;
  const value = Number(p.cents.value);
  p.display.value = p.percent
    ? percentToText(value)
    : formatCentsAsDollars(value);
}

/** Programmatic update (presets) from cents / basis points. */
export function setMoneyFieldValue(
  field: HTMLElement,
  value: number | null,
): void {
  const p = parts(field);
  if (!p) return;
  p.display.value =
    value === null
      ? ""
      : p.percent
        ? percentToText(value)
        : formatCentsAsDollars(value);
  // The shared handler refreshes the echo; the sync after it has the last word.
  p.display.dispatchEvent(new Event("input", { bubbles: true }));
  syncMoneyField(field, true);
}

const fieldOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof HTMLInputElement && target.matches("[data-money-display]")
    ? target.closest<HTMLElement>("[data-money-field]")
    : null;

export function initMoneyFields(root: Document = document): void {
  root.addEventListener("input", (event) => {
    const field = fieldOf(event.target);
    if (!field) return;
    if (syncMoneyField(field) && field.dataset.invalid === "true")
      show(parts(field)!, "");
  });
  root.addEventListener("focusout", (event) => {
    const field = fieldOf(event.target);
    if (!field) return;
    if (syncMoneyField(field, true)) normalise(parts(field)!);
  });
  root.addEventListener(
    "invalid",
    (event) => {
      const field = fieldOf(event.target);
      if (!field) return;
      const input = event.target as HTMLInputElement;
      show(
        parts(field)!,
        input.value.trim()
          ? input.validationMessage
          : `Enter ${field.dataset.moneyLabel ?? "a value"}.`,
      );
    },
    true,
  );
  root.addEventListener(
    "reset",
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      queueMicrotask(() => {
        for (const field of form.querySelectorAll<HTMLElement>(
          "[data-money-field]",
        )) {
          const p = parts(field);
          if (!p) continue;
          show(p, "");
          syncMoneyField(field);
        }
      });
    },
    true,
  );
  for (const field of root.querySelectorAll<HTMLElement>("[data-money-field]"))
    syncMoneyField(field);
}

initMoneyFields();
