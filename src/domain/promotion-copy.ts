import { formatPercent, formatUsd } from "./money-input.ts";

interface PromotionLike {
  kind: string;
  percentBps: number | null;
  amountMinor: number | null;
  maxDiscountMinor: number | null;
  bundleQty: number | null;
  bundlePriceMinor: number | null;
}

/** One-line plain-language description: "25% off (max $5.00)", "3 for $25.00". */
export function promotionSummary(promo: PromotionLike): string {
  if (promo.kind === "percent_off" && promo.percentBps !== null) {
    const label = `${formatPercent(promo.percentBps)} off`;
    return promo.maxDiscountMinor
      ? `${label} (max ${formatUsd(promo.maxDiscountMinor)})`
      : label;
  }
  if (promo.kind === "fixed_off" && promo.amountMinor !== null)
    return `${formatUsd(promo.amountMinor)} off`;
  if (
    promo.kind === "bundle_fixed_price" &&
    promo.bundleQty !== null &&
    promo.bundlePriceMinor !== null
  )
    return `${promo.bundleQty} for ${formatUsd(promo.bundlePriceMinor)}`;
  return promo.kind;
}

/** Confirmation copy for flipping a live/paused discount. */
export function promotionToggleConfirm(title: string, activeNow: boolean) {
  return activeNow
    ? {
        title: `Pause “${title}”?`,
        message:
          "Customers stop getting this discount at checkout right away. You can turn it back on from this list.",
        label: "Pause discount",
      }
    : {
        title: `Make “${title}” live?`,
        message:
          "Customers will get this discount on new checkouts as soon as you confirm.",
        label: "Make it live",
      };
}
