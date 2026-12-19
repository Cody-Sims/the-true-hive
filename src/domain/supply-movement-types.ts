import { humanizeToken } from "./order-states.ts";
import type { StatusTone } from "./order-states.ts";

export type SupplyMovementTypeKey =
  "initial_stock" | "restock" | "batch_consumption" | "correction" | "waste";

export interface SupplyMovementTypeInfo {
  key: SupplyMovementTypeKey;
  /** Short label for the badge on a row. */
  label: string;
  /** Label for the filter chip. */
  chipLabel: string;
  tone: StatusTone;
}

/** Raw-material movement types; the order is the chip order. */
export const SUPPLY_MOVEMENT_TYPES: readonly SupplyMovementTypeInfo[] = [
  {
    key: "initial_stock",
    label: "Initial stock",
    chipLabel: "Initial stock",
    tone: "info",
  },
  { key: "restock", label: "Restock", chipLabel: "Restock", tone: "ok" },
  {
    key: "batch_consumption",
    label: "Batch use",
    chipLabel: "Batch use",
    tone: "neutral",
  },
  {
    key: "correction",
    label: "Correction",
    chipLabel: "Corrections",
    tone: "warn",
  },
  { key: "waste", label: "Waste", chipLabel: "Waste", tone: "bad" },
];

export const SUPPLY_MOVEMENT_TYPE_KEYS = SUPPLY_MOVEMENT_TYPES.map(
  (type) => type.key,
) as readonly SupplyMovementTypeKey[];

export function isSupplyMovementTypeKey(
  value: unknown,
): value is SupplyMovementTypeKey {
  return SUPPLY_MOVEMENT_TYPE_KEYS.includes(value as SupplyMovementTypeKey);
}

/** Unknown types render as their humanised raw value instead of a guess. */
export function resolveSupplyMovementType(raw: string): {
  key: string;
  label: string;
  tone: StatusTone;
} {
  const known = SUPPLY_MOVEMENT_TYPES.find((type) => type.key === raw);
  return known
    ? { key: known.key, label: known.label, tone: known.tone }
    : { key: raw, label: humanizeToken(raw), tone: "neutral" };
}
