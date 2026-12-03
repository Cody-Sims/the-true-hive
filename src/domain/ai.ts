export type AiDraftKind = "batch" | "sale" | "product";

export interface AiInventoryDraft {
  kind: AiDraftKind;
  summary: string;
  lines: {
    raw: string;
    variantKey?: string;
    productKey?: string;
    supplyKey?: string;
    quantity: number;
    unit?: string;
    ambiguous?: boolean;
  }[];
  warnings: string[];
}

export interface AiInventoryContext {
  supplies: { key: string; name: string }[];
  variants: { key: string; title: string; label: string }[];
  products: { key: string; title: string }[];
}
