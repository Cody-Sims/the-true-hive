import { humanizeToken } from "./order-states.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";
import type { StatusTone } from "./order-states.ts";

export type MovementTypeKey =
  | "adjustment"
  | "order_pickup"
  | "stand_sale"
  | "batch_output"
  | "curing_discard"
  | "gifted_sample"
  | "referral_redemption"
  | "loyalty_redemption";

export interface MovementTypeInfo {
  key: MovementTypeKey;
  /** Short label for the type badge on a row. */
  label: string;
  /** Plural label for the filter chip and filter dropdown. */
  chipLabel: string;
  tone: StatusTone;
  /** Usual direction of stock: "in" adds units, "out" removes them, "either" is a manual correction. */
  sign: "in" | "out" | "either";
}

/** Single source for movement types; the order is the chip order. */
export const MOVEMENT_TYPES: readonly MovementTypeInfo[] = [
  {
    key: "order_pickup",
    label: "Order pickup",
    chipLabel: "Order pickups",
    tone: "ok",
    sign: "out",
  },
  {
    key: "stand_sale",
    label: "Stand sale",
    chipLabel: "Stand sales",
    tone: "info",
    sign: "out",
  },
  {
    key: "batch_output",
    label: "Batch output",
    chipLabel: "Batch pours",
    tone: "ok",
    sign: "in",
  },
  {
    key: "curing_discard",
    label: "Curing discard",
    chipLabel: "Curing discards",
    tone: "bad",
    sign: "out",
  },
  {
    key: "gifted_sample",
    label: "Gifted sample",
    chipLabel: "Gifted samples",
    tone: "warn",
    sign: "out",
  },
  {
    key: "loyalty_redemption",
    label: "Loyalty reward",
    chipLabel: "Loyalty rewards",
    tone: "warn",
    sign: "out",
  },
  {
    key: "referral_redemption",
    label: "Referral reward",
    chipLabel: "Referral rewards",
    tone: "warn",
    sign: "out",
  },
  {
    key: "adjustment",
    label: "Adjustment",
    chipLabel: "Manual counts",
    tone: "neutral",
    sign: "either",
  },
];

export const MOVEMENT_TYPE_KEYS = MOVEMENT_TYPES.map(
  (type) => type.key,
) as readonly MovementTypeKey[];

export function isMovementTypeKey(value: unknown): value is MovementTypeKey {
  return (
    typeof value === "string" &&
    (MOVEMENT_TYPE_KEYS as readonly string[]).includes(value)
  );
}

/** [value, label] pairs for the type filter, starting with "All types". */
export const MOVEMENT_FILTER_OPTIONS: readonly (readonly [string, string])[] = [
  ["", "All types"],
  ...MOVEMENT_TYPES.map((type) => [type.key, type.chipLabel] as const),
];

export interface ResolvedMovementType {
  /** The recognised key, or the raw value when unknown ("" when absent). */
  key: string;
  label: string;
  tone: StatusTone;
  sign: MovementTypeInfo["sign"];
  known: boolean;
}

/**
 * A missing type is a legacy manual count and resolves to "adjustment". A
 * non-empty unrecognised type keeps its own humanised label so it is never
 * mistaken for a manual count.
 */
export function resolveMovementType(raw: unknown): ResolvedMovementType {
  const value = typeof raw === "string" ? raw.trim() : "";
  const info = MOVEMENT_TYPES.find((type) => type.key === value);
  if (info) return { ...info, known: true };
  if (!value) {
    const adjustment = MOVEMENT_TYPES.find((t) => t.key === "adjustment")!;
    return { ...adjustment, known: true };
  }
  return {
    key: value,
    label: humanizeToken(value),
    tone: "neutral",
    sign: "either",
    known: false,
  };
}

export interface DeltaView {
  sign: "in" | "out" | "none";
  icon: StatusIcon;
  tone: StatusTone;
  /** "+12" / "−3" (U+2212) / "0" */
  signed: string;
  /** "+12 units" / "−1 unit" */
  text: string;
  /** "increase of 12 units" / "decrease of 1 unit" / "no change" */
  accessibleLabel: string;
}

/** Delta chip content. Never throws; a non-finite delta reads as no change. */
export function deltaView(
  delta: unknown,
  unit = "unit",
  units = `${unit}s`,
): DeltaView {
  const value =
    typeof delta === "number" && Number.isFinite(delta) ? Math.trunc(delta) : 0;
  const size = Math.abs(value);
  const noun = size === 1 ? unit : units;
  if (value === 0)
    return {
      sign: "none",
      icon: "minus",
      tone: "neutral",
      signed: "0",
      text: `0 ${units}`,
      accessibleLabel: "no change",
    };
  const up = value > 0;
  return {
    sign: up ? "in" : "out",
    icon: up ? "arrow-up" : "arrow-down",
    tone: up ? "ok" : "warn",
    signed: `${up ? "+" : "\u2212"}${size}`,
    text: `${up ? "+" : "\u2212"}${size} ${noun}`,
    accessibleLabel: `${up ? "increase" : "decrease"} of ${size} ${noun}`,
  };
}
