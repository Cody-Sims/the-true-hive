import type { AdminInventoryLevel, AdminProduct } from "../../domain/admin.ts";
import { pageHref, pageQuery, pluralize } from "./presentation.ts";

export const inventoryCategories = [
  ["honey", "Honey"],
  ["soap", "Soap"],
  ["candles", "Candles"],
  ["gifts", "Gifts"],
] as const;
export const stockFilters = [
  ["all", "All inventory"],
  ["in", "In stock"],
  ["out", "Out of stock"],
  ["untracked", "Not tracked"],
] as const;

export function inventoryQuery(url: URL) {
  const category = url.searchParams.get("category") ?? "all";
  const stock = url.searchParams.get("stock") ?? "all";
  // `location` is an alias so every page can name a stock location the same way;
  // `stock` stays the stock-state filter here.
  const locationKey =
    url.searchParams.get("locationKey") ??
    url.searchParams.get("location") ??
    "";
  return {
    ...pageQuery(url),
    category: inventoryCategories.some(([key]) => key === category)
      ? category
      : "all",
    stock: stockFilters.some(([key]) => key === stock) ? stock : "all",
    locationKey: /^[a-z0-9][a-z0-9-]{0,79}$/.test(locationKey)
      ? locationKey
      : "",
  };
}
export type InventoryQuery = ReturnType<typeof inventoryQuery>;

export function inventoryHref(
  query: InventoryQuery,
  changes: Partial<InventoryQuery> & { variant?: string } = {},
) {
  const next = { ...query, ...changes };
  return pageHref("/inventory/products", next.offset, next.search, {
    locationKey: next.locationKey,
    category: next.category,
    stock: next.stock,
    ...(changes.variant ? { variant: changes.variant } : {}),
  });
}

export function inventoryFamilySummary(levels: (AdminInventoryLevel | null)[]) {
  const tracked = levels.filter((level) => level !== null);
  const count = pluralize(levels.length, "variant");
  if (!tracked.length) return `${count} · Not tracked here`;
  const available = tracked
    .reduce((total, level) => total + level.sellable, 0)
    .toLocaleString("en-US");
  const untracked = levels.length - tracked.length;
  return `${count} · ${available} available${untracked ? ` · ${untracked} not tracked` : ""}`;
}

export function stockHistoryHref(variantKey: string, locationKey = "") {
  const query = new URLSearchParams({ variantKey });
  if (locationKey) query.set("locationKey", locationKey);
  return `/inventory/history?${query}`;
}

export function stockState(level: AdminInventoryLevel | null) {
  return !level ? "untracked" : level.sellable === 0 ? "out" : "in";
}

export function inventoryRows(products: AdminProduct[], query: InventoryQuery) {
  const search = query.search.toLocaleLowerCase();
  return products.flatMap((product) =>
    product.variants.flatMap((variant) => {
      const level =
        variant.levels.find(
          (entry) => entry.locationKey === query.locationKey,
        ) ?? null;
      const matchesSearch =
        !search ||
        [product.title, product.slug, variant.sku].some((value) =>
          value.toLocaleLowerCase().includes(search),
        );
      if (
        !matchesSearch ||
        (query.category !== "all" && query.category !== product.category) ||
        (query.stock !== "all" && query.stock !== stockState(level))
      )
        return [];
      return [{ product, variant, level }];
    }),
  );
}
