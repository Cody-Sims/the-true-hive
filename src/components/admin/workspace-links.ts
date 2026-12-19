/**
 * Menu breakpoint shared by the navbar. CSS cannot import this value, so
 * InventoryNavbar.astro's `@media (max-width: 900px)` must match it; a test in
 * tests/site/inventory-navigation.test.ts enforces that. The client reads the
 * value from `data-menu-breakpoint` on the navbar instead of repeating it.
 */
export const INVENTORY_MENU_BREAKPOINT_PX = 900;

export interface WorkspaceLink {
  key: string;
  href: string;
  label: string;
}

export const ORDER_TABS: readonly WorkspaceLink[] = [
  { key: "online", href: "/inventory/orders", label: "Online orders" },
  { key: "pickups", href: "/inventory/pickups", label: "Pickups" },
  { key: "sales", href: "/inventory/sales", label: "Stand sales" },
  { key: "samples", href: "/inventory/sales/samples", label: "Samples" },
  { key: "growth", href: "/inventory/growth", label: "Growth" },
];

export const STORE_TABS: readonly WorkspaceLink[] = [
  { key: "checkout", href: "/inventory/store", label: "Checkout" },
  {
    key: "locations",
    href: "/inventory/locations",
    label: "Locations & pickup",
  },
  { key: "cards", href: "/inventory/growth/cards", label: "QR cards" },
];

export const HISTORY_TABS: readonly WorkspaceLink[] = [
  { key: "products", href: "/inventory/history", label: "Products" },
  { key: "supplies", href: "/inventory/supplies/history", label: "Supplies" },
];

export const SUPPLIES_TABS: readonly WorkspaceLink[] = [
  { key: "supplies", href: "/inventory/supplies", label: "Raw supplies" },
  { key: "batches", href: "/inventory/batches", label: "Batches" },
  { key: "assistant", href: "/inventory/assistant", label: "AI entry" },
];

export type InventorySection =
  "products" | "supplies" | "orders" | "history" | "store" | "team";

export interface InventorySectionInfo {
  section: InventorySection;
  label: string;
  href: string;
}

export const INVENTORY_SECTIONS: readonly InventorySectionInfo[] = [
  { section: "products", label: "Products", href: "/inventory/products" },
  { section: "supplies", label: "Supplies", href: "/inventory/supplies" },
  { section: "orders", label: "Orders", href: "/inventory/orders" },
  { section: "history", label: "History", href: "/inventory/history" },
  { section: "store", label: "Store settings", href: "/inventory/store" },
  { section: "team", label: "Team board", href: "/team-sprint" },
];

const under = (path: string, base: string) =>
  path === base || path.startsWith(`${base}/`);

/** Navbar section for a path. History routes win over the Supplies prefix. */
export function sectionForPath(path: string): InventorySection | undefined {
  if (under(path, "/inventory/supplies/history")) return "history";
  if (under(path, "/inventory/history")) return "history";
  if (
    under(path, "/inventory/supplies") ||
    under(path, "/inventory/batches") ||
    path === "/inventory/assistant"
  )
    return "supplies";
  if (
    under(path, "/inventory/growth/cards") ||
    under(path, "/inventory/store") ||
    under(path, "/inventory/locations")
  )
    return "store";
  if (
    under(path, "/inventory/orders") ||
    under(path, "/inventory/pickups") ||
    under(path, "/inventory/sales") ||
    under(path, "/inventory/growth")
  )
    return "orders";
  if (under(path, "/inventory/products")) return "products";
  if (under(path, "/team-sprint")) return "team";
  return undefined;
}

export function sectionLinks(
  section: InventorySection | undefined,
): readonly WorkspaceLink[] {
  if (section === "orders") return ORDER_TABS;
  if (section === "store") return STORE_TABS;
  if (section === "history") return HISTORY_TABS;
  if (section === "supplies") return SUPPLIES_TABS;
  return [];
}

/** Tab matching a path; longer hrefs win (samples under sales, cards under growth). */
export function currentLink(
  links: readonly WorkspaceLink[],
  path: string,
): WorkspaceLink | undefined {
  let best: WorkspaceLink | undefined;
  for (const link of links)
    if (
      under(path, link.href) &&
      (!best || link.href.length > best.href.length)
    )
      best = link;
  return best;
}
