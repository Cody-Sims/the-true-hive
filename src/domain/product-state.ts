import { humanizeToken, type StatusTone } from "./order-states.ts";

export type ProductStatusView = {
  label: string;
  tone: StatusTone;
  summary: string;
};

const PRODUCT_STATUS_VIEWS: Record<string, ProductStatusView> = {
  draft: {
    label: "Draft",
    tone: "neutral",
    summary: "Not visible to customers.",
  },
  published: {
    label: "Published",
    tone: "ok",
    summary: "Visible on the storefront.",
  },
  archived: {
    label: "Archived",
    tone: "warn",
    summary: "Hidden from the storefront. Stock and history are kept.",
  },
};

export function productStatusView(
  status: string | null | undefined,
): ProductStatusView {
  if (status && Object.hasOwn(PRODUCT_STATUS_VIEWS, status))
    return PRODUCT_STATUS_VIEWS[status]!;
  return {
    label: humanizeToken(status),
    tone: "neutral",
    summary: "This status is not recognised by this version of the app.",
  };
}

export type StockKey = "in" | "out" | "untracked";

export const STOCK_STATE_VIEWS: Record<
  StockKey,
  { label: string; tone: StatusTone }
> = {
  in: { label: "In stock", tone: "ok" },
  out: { label: "Out of stock", tone: "bad" },
  untracked: { label: "Not tracked", tone: "neutral" },
};

export function stockKeyFor(level: { sellable: number } | null): StockKey {
  return !level ? "untracked" : level.sellable === 0 ? "out" : "in";
}
