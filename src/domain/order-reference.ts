/** Pure order-reference helpers shared by the admin UI, customer pages and the lookup API. */

const COMPACT_HEX = /^[0-9a-f]+$/;

/** The 8-character upper-case reference printed on receipts and shown in the pickup UI ("A6F95E95"). Empty when the id has no usable characters. */
export function orderReference(id: unknown): string {
  if (typeof id !== "string") return "";
  return id
    .replace(/[^0-9a-z]/gi, "")
    .slice(0, 8)
    .toUpperCase();
}

/**
 * Normalises what a customer typed ("a6f9-5e95", "#A6F95E95", a full order id) to lower-case hex
 * without dashes (8 to 32 characters), or null when it cannot be an order reference.
 */
export function normalizeOrderReference(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const trimmed = value.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F-]{8,36}$/.test(trimmed)) return null;
  const compact = trimmed.replaceAll("-", "").toLowerCase();
  return compact.length >= 8 &&
    compact.length <= 32 &&
    COMPACT_HEX.test(compact)
    ? compact
    : null;
}
