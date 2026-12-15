export type ProductCategory = "soap" | "honey" | "candles" | "gifts";
export type ProductImage = "soap" | "honey" | "candle";

export interface ProductLine {
  key: string;
  slug: string;
  title: string;
  baseSummary: string;
  baseDescription: string;
  category: ProductCategory;
  displayOrder: number;
}

export interface ProductMerchandising {
  badge?: string;
  hook?: string;
  story?: string;
  notes?: string[];
  scores?: [number, number, number];
}

export interface ProductPhoto {
  id: string;
  alt: string;
  width: number;
  height: number;
  bytes: number;
}

export interface ProductVariant {
  key: string;
  label: string;
  priceMinor: number | null;
  currency: "USD";
  stock?: ProductStock;
}

export type ProductStock =
  | { state: "low_stock"; remaining: number }
  | {
      state: "available" | "out_of_stock" | "not_offered" | "unverified";
      remaining?: never;
    };

export interface Product {
  key: string;
  slug: string;
  title: string;
  summary: string;
  details: string[];
  ingredients?: string[];
  category: ProductCategory;
  imageKey: ProductImage;
  photo?: ProductPhoto | null;
  kind: "concept" | "active";
  lineKey?: string | null;
  lineSlug?: string | null;
  lineTitle?: string | null;
  scentLabel?: string | null;
  merchandising?: ProductMerchandising | null;
  variants: ProductVariant[];
}

export interface Catalog {
  source: "showcase" | "database";
  products: Product[];
  lines?: ProductLine[];
}

export type Availability = {
  variantKey: string;
  locationKey: string;
} & (ProductStock | { state: "concept"; remaining?: never });

export function projectProductMerchandising(
  value: unknown,
): ProductMerchandising | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const projected: ProductMerchandising = {};
  if (typeof raw["badge"] === "string") {
    const badge = raw["badge"].trim();
    if (
      badge &&
      [...badge].length <= 80 &&
      !/[\r\n\0\ud800-\udfff]/u.test(badge)
    )
      projected.badge = badge;
  }
  if (typeof raw["hook"] === "string") {
    const hook = raw["hook"].trim();
    if (hook && [...hook].length <= 300 && !/[\0\ud800-\udfff]/u.test(hook))
      projected.hook = hook;
  }
  if (typeof raw["story"] === "string") {
    const story = raw["story"].trim();
    if (story && [...story].length <= 2000 && !/[\0\ud800-\udfff]/u.test(story))
      projected.story = story;
  }
  if (Array.isArray(raw["notes"])) {
    const notes = raw["notes"]
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter(
        (entry) =>
          entry.length > 0 &&
          [...entry].length <= 100 &&
          !/[\r\n\0\ud800-\udfff]/u.test(entry),
      )
      .slice(0, 10);
    if (notes.length > 0) projected.notes = notes;
  }
  if (
    Array.isArray(raw["scores"]) &&
    raw["scores"].length === 3 &&
    raw["scores"].every(
      (entry): entry is number =>
        typeof entry === "number" &&
        Number.isInteger(entry) &&
        entry >= 0 &&
        entry <= 100,
    )
  ) {
    projected.scores = [
      raw["scores"][0]!,
      raw["scores"][1]!,
      raw["scores"][2]!,
    ];
  }
  return Object.keys(projected).length > 0 ? projected : null;
}
