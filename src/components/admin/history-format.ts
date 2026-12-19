import { shortOrderId } from "./presentation.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export interface VariantOption {
  key: string;
  label: string;
  productTitle: string;
}

/** "The True Soap — 4 oz bar"; falls back to whichever part exists. */
export function variantText(item: {
  label?: string | null | undefined;
  productTitle?: string | null | undefined;
}) {
  return [item.productTitle, item.label].filter(Boolean).join(" — ");
}

/** Keys of variants whose product + label text is shared with another variant. */
export function ambiguousVariantKeys(variants: VariantOption[]) {
  const seen = new Map<string, string[]>();
  for (const item of variants) {
    const text = variantText(item);
    seen.set(text, [...(seen.get(text) ?? []), item.key]);
  }
  return new Set([...seen.values()].filter((k) => k.length > 1).flat());
}

/** Adds the variant key to a label that would otherwise read like another variant. */
export function variantDisplay(
  text: string,
  key: string,
  ambiguous: ReadonlySet<string>,
) {
  return ambiguous.has(key) ? `${text} · ${key}` : text;
}

/**
 * Reason text for people: the order id is already the row's "Order #…" link and
 * the operation id lives in the technical details, so both are dropped from the
 * sentence; any other id is shortened.
 */
export function readableReason(reason: string, orderId?: string | null) {
  const own = orderId?.toLowerCase();
  return reason
    .replace(/;?\s*operation\s+[0-9a-f-]{36}/gi, "")
    .replace(new RegExp(`\\s+(${UUID.source})`, "gi"), (_match, id: string) =>
      id.toLowerCase() === own ? "" : ` ${shortOrderId(id)}`,
    )
    .replace(UUID, (id) => shortOrderId(id))
    .replace(/\s+([:;,.])/g, "$1")
    .trim();
}
