import { normalizePromoCode } from "../domain/promotions.ts";

const KEY = "true-hive:shop-promo";

function validCode(value: string | null): string | null {
  try {
    return normalizePromoCode(value);
  } catch {
    return null;
  }
}

export function readShopPromo(): string | null {
  const url = new URL(window.location.href);
  const codes = url.searchParams.getAll("promo");
  const incoming =
    (url.pathname === "/goods" || url.pathname === "/cart") &&
    codes.length === 1
      ? validCode(codes[0]!)
      : null;
  try {
    if (!incoming) return validCode(window.sessionStorage.getItem(KEY));
    window.sessionStorage.setItem(KEY, incoming);
    url.searchParams.delete("promo");
    window.history.replaceState(window.history.state, "", url);
  } catch {
    // The current page can still use the code if storage/history is blocked.
  }
  return incoming;
}

export function clearShopPromo(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // The cart can still clear the code in memory.
  }
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("promo")) {
      url.searchParams.delete("promo");
      window.history.replaceState(window.history.state, "", url);
    }
  } catch {
    // URL cleanup is best effort when history is unavailable.
  }
}
