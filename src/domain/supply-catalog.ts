import type { MassUnit } from "./mass.ts";
import type { StatusTone } from "./order-states.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";

/** One label source for the create form, the filter and the rows. */
export const SUPPLY_CATEGORIES = [
  { key: "oil", label: "Oils", short: "Oils" },
  { key: "butter", label: "Butters", short: "Butters" },
  { key: "wax", label: "Waxes", short: "Waxes" },
  { key: "additive", label: "Additives & fragrances", short: "Additives" },
  { key: "lye", label: "Lye", short: "Lye" },
  { key: "liquid", label: "Liquids", short: "Liquids" },
  { key: "other", label: "Other", short: "Other" },
] as const;

export type SupplyCategoryKey = (typeof SUPPLY_CATEGORIES)[number]["key"];

export function supplyCategoryLabel(key: string): string {
  return (
    SUPPLY_CATEGORIES.find((category) => category.key === key)?.label ??
    key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " ")
  );
}

/** Same unit set in every supply form. */
export const SUPPLY_UNITS: readonly MassUnit[] = ["oz", "g", "lb", "kg"];
/** Display unit stored on a supply: the server only keeps grams or ounces. */
export function preferredDisplayUnit(unit: string): "g" | "oz" {
  return unit === "g" || unit === "kg" ? "g" : "oz";
}
export const MASS_UNIT_STORAGE_KEY = "inventory.massUnit";

export type SupplyStockState = "out" | "low" | "ok" | "archived";

interface StockSubject {
  onHandMg: number;
  reorderThresholdMg: number;
  archived?: boolean;
  name?: string;
}

/** "Low" means at or below the reorder level; nothing is low when no level is set. */
export function supplyStockState(supply: StockSubject): SupplyStockState {
  if (supply.archived) return "archived";
  if (supply.onHandMg <= 0) return "out";
  return supply.reorderThresholdMg > 0 &&
    supply.onHandMg <= supply.reorderThresholdMg
    ? "low"
    : "ok";
}

export const SUPPLY_STOCK_VIEWS: Record<
  SupplyStockState,
  { label: string; tone: StatusTone; icon: StatusIcon }
> = {
  out: { label: "Out of stock", tone: "bad", icon: "ban" },
  low: { label: "Low stock", tone: "warn", icon: "alert" },
  ok: { label: "In stock", tone: "ok", icon: "check" },
  archived: { label: "Archived", tone: "neutral", icon: "minus" },
};

const SORT_RANK: Record<SupplyStockState, number> = {
  out: 0,
  low: 1,
  ok: 2,
  archived: 3,
};

/** Out first, then low, then by name. */
export function compareSupplies(a: StockSubject, b: StockSubject): number {
  return (
    SORT_RANK[supplyStockState(a)] - SORT_RANK[supplyStockState(b)] ||
    (a.name ?? "").localeCompare(b.name ?? "", "en", { sensitivity: "base" })
  );
}

export function sortSupplies<T extends StockSubject>(supplies: readonly T[]) {
  return [...supplies].sort(compareSupplies);
}

export function countNeedingRestock(supplies: readonly StockSubject[]) {
  let out = 0;
  let low = 0;
  for (const supply of supplies) {
    const state = supplyStockState(supply);
    if (state === "out") out += 1;
    else if (state === "low") low += 1;
  }
  return { out, low, total: out + low };
}

/** Rounded share of the reorder level on hand, or null when no level is set. */
export function reorderPercent(supply: StockSubject): number | null {
  return supply.reorderThresholdMg > 0
    ? Math.round((supply.onHandMg / supply.reorderThresholdMg) * 100)
    : null;
}

/** Short ID suggestion from a supply name: lower-case words joined by single hyphens. */
export function slugifySupplyKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
}

export const SUPPLY_KEY_PATTERN = "[a-z0-9]+(-[a-z0-9]+)*";
export const SUPPLY_KEY_MESSAGE =
  "Use lower-case letters and numbers separated by single hyphens, like olive-oil.";

export type SupplyAction =
  "restock" | "correction-add" | "correction-sub" | "waste";

export const SUPPLY_ACTIONS: readonly {
  value: SupplyAction;
  label: string;
  hint: string;
  reason: string;
  sign: 1 | -1;
}[] = [
  {
    value: "restock",
    label: "Add stock (delivery)",
    hint: "New material arrived. Adds to the balance.",
    reason: "Supplier restock delivery",
    sign: 1,
  },
  {
    value: "correction-add",
    label: "Count correction: found more",
    hint: "You weighed it and there is more than recorded. Adds the difference.",
    reason: "Recount: found more than recorded",
    sign: 1,
  },
  {
    value: "correction-sub",
    label: "Count correction: found less",
    hint: "You weighed it and there is less than recorded. Removes the difference.",
    reason: "Recount: found less than recorded",
    sign: -1,
  },
  {
    value: "waste",
    label: "Remove: waste or spoilage",
    hint: "Spilled, expired or thrown away. Removes from the balance.",
    reason: "Waste or spoilage",
    sign: -1,
  },
];

export function supplyAction(value: string) {
  return SUPPLY_ACTIONS.find((action) => action.value === value);
}

/** Total paid for a restock divided by the quantity, in dollars per unit. */
export function costPerUnit(
  totalDollars: number,
  quantity: number,
): number | null {
  return Number.isFinite(totalDollars) &&
    Number.isFinite(quantity) &&
    quantity > 0 &&
    totalDollars >= 0
    ? totalDollars / quantity
    : null;
}
