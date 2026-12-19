import { humanizeToken } from "./order-states.ts";

/** Channel values the stand-sale API accepts, with the one label used by the form and the recent list. */
export const STAND_SALE_CHANNELS = [
  { value: "farm_stand", label: "Farm stand" },
  { value: "farmers_market", label: "Farmers market" },
  { value: "in_person", label: "In person" },
  { value: "other", label: "Other" },
] as const;

const SOURCE_LABELS: Record<string, string> = {
  manual: "Manual",
  ai_text: "AI text",
  ai_photo: "Photo OCR",
};

export function standSaleChannelLabel(value: string): string {
  return (
    STAND_SALE_CHANNELS.find((channel) => channel.value === value)?.label ??
    humanizeToken(value)
  );
}

export function standSaleSourceLabel(value: string): string {
  return SOURCE_LABELS[value] ?? humanizeToken(value);
}

/**
 * `sold_at` stores the calendar date the operator chose as midnight UTC, so
 * the date is read in UTC. Formatting it in the store zone would show the day
 * before.
 */
export function soldDate(soldAt: string): string {
  const date = new Date(soldAt);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

/** Newest sale date first; the incoming (recorded-time) order breaks ties. */
export function sortStandSales<T extends { soldAt: string }>(
  sales: readonly T[],
): T[] {
  return sales
    .map((sale, index) => ({ sale, index, day: soldDate(sale.soldAt) }))
    .sort((a, b) =>
      a.day === b.day ? a.index - b.index : a.day < b.day ? 1 : -1,
    )
    .map(({ sale }) => sale);
}

export interface SaleStockLevel {
  onHand: number;
  sellable: number;
}
export interface SaleVariantStock {
  priceMinor: number | null;
  levels: Record<string, SaleStockLevel>;
}
export type SaleStock = Record<string, SaleVariantStock>;

/** Units that can be sold at a location; a variant without a stock record there has none. */
export function sellableAt(
  stock: SaleStock | null,
  variantKey: string,
  locationKey: string,
): number | null {
  if (!stock) return null;
  return stock[variantKey]?.levels[locationKey]?.sellable ?? 0;
}

/**
 * In-stock variants first (most sellable first, then the original order),
 * out-of-stock variants after them in the original order. Without stock data
 * everything stays in the original order and counts as in stock.
 */
export function partitionSaleVariants<T extends { key: string }>(
  variants: readonly T[],
  stock: SaleStock | null,
  locationKey: string,
): { inStock: T[]; outOfStock: T[] } {
  if (!stock) return { inStock: [...variants], outOfStock: [] };
  const indexed = variants.map((variant, index) => ({
    variant,
    index,
    sellable: sellableAt(stock, variant.key, locationKey) ?? 0,
  }));
  return {
    inStock: indexed
      .filter((entry) => entry.sellable > 0)
      .sort((a, b) => b.sellable - a.sellable || a.index - b.index)
      .map((entry) => entry.variant),
    outOfStock: indexed
      .filter((entry) => entry.sellable <= 0)
      .map((entry) => entry.variant),
  };
}

export interface SaleTotal {
  units: number;
  /** Null when any sold variant has no price. */
  valueMinor: number | null;
}

export function saleTotal(
  quantities: Record<string, number>,
  stock: SaleStock | null,
): SaleTotal {
  let units = 0;
  let valueMinor: number | null = 0;
  for (const [key, quantity] of Object.entries(quantities)) {
    if (!(quantity > 0)) continue;
    units += quantity;
    const price = stock?.[key]?.priceMinor ?? null;
    valueMinor =
      valueMinor === null || price === null
        ? null
        : valueMinor + price * quantity;
  }
  return { units, valueMinor: units === 0 ? 0 : valueMinor };
}
