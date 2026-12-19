// Admin forms speak dollars and percents; the server contracts keep integer
// cents and basis points. Parsing wraps parseDollarsToCents (the shared
// integer-arithmetic parser, so no 0.1 + 0.2 drift) with stricter shape checks,
// field-specific messages and min/max. A percent is parsed with the same
// two-decimal rule: 12.5 -> 1250 basis points.
import { parseDollarsToCents } from "../components/admin/money-input.ts";

export const MAX_MONEY_CENTS = 99_999_999;
export const MAX_PERCENT_BPS = 10_000;

export type InputResult =
  { ok: true; value: number } | { ok: false; error: string };

const fail = (error: string): InputResult => ({ ok: false, error });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function parseDecimal(
  text: unknown,
  label: string,
  example: string,
): InputResult {
  const raw = String(text ?? "")
    .trim()
    .replace(/^\$\s*/, "");
  if (!raw) return fail(`Enter ${label}.`);
  if (raw.startsWith("-")) return fail(`${capital(label)} can't be negative.`);
  const grouped = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(raw);
  const plain = /^\d*(\.\d*)?$/.test(raw);
  const [whole = "", fraction = ""] = raw.replaceAll(",", "").split(".");
  if ((!grouped && !plain) || (!whole && !fraction))
    return fail(`Enter ${label} as a number such as ${example}.`);
  if (fraction.length > 2)
    return fail(`${capital(label)} can have at most 2 decimal places.`);
  const value = parseDollarsToCents(raw);
  if (value === null) return fail(`${capital(label)} is too large.`);
  return { ok: true, value };
}

/** "4.50" | "12" | "$1,234.50" -> integer cents. */
export function parseUsdInput(
  text: unknown,
  options: { label?: string; min?: number; max?: number } = {},
): InputResult {
  const label = options.label ?? "an amount";
  const parsed = parseDecimal(text, label, "4.50");
  if (!parsed.ok) return parsed;
  const min = options.min ?? 0;
  const max = options.max ?? MAX_MONEY_CENTS;
  if (parsed.value < min)
    return fail(`${capital(label)} must be at least ${formatUsd(min)}.`);
  if (parsed.value > max)
    return fail(`${capital(label)} can't be more than ${formatUsd(max)}.`);
  return parsed;
}

/** Same as parseUsdInput, but blank text means "not set" (null). */
export function parseOptionalUsdInput(
  text: unknown,
  options: { label?: string; min?: number; max?: number } = {},
): InputResult | { ok: true; value: null } {
  return String(text ?? "").trim()
    ? parseUsdInput(text, options)
    : { ok: true, value: null };
}

/** Integer cents -> "$1,234.50". Invalid input yields an empty string. */
export function formatUsd(cents: number | null | undefined): string {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) return "";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

/** Integer cents -> plain editable text: 450 -> "4.50", 1200 -> "12.00". */
export function centsToDollarsText(cents: number | null | undefined): string {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0)
    return "";
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** "25" | "12.5" | "25%" -> basis points (2500, 1250). At most 2 decimals. */
export function parsePercentInput(
  text: unknown,
  options: { label?: string; min?: number; max?: number } = {},
): InputResult {
  const label = options.label ?? "a percent";
  const parsed = parseDecimal(
    String(text ?? "")
      .trim()
      .replace(/%$/, ""),
    label,
    "25 or 12.5",
  );
  if (!parsed.ok) return parsed;
  const min = options.min ?? 1;
  const max = options.max ?? MAX_PERCENT_BPS;
  if (parsed.value < min)
    return fail(`${capital(label)} must be at least ${formatPercent(min)}.`);
  if (parsed.value > max)
    return fail(`${capital(label)} can't be more than ${formatPercent(max)}.`);
  return parsed;
}

/** Basis points -> editable text without the sign: 2500 -> "25", 1250 -> "12.5". */
export function percentToText(bps: number | null | undefined): string {
  if (typeof bps !== "number" || !Number.isSafeInteger(bps) || bps < 0)
    return "";
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** Basis points -> "25%" | "12.5%" | "12.25%". */
export function formatPercent(bps: number | null | undefined): string {
  const text = percentToText(bps);
  return text ? `${text}%` : "";
}
