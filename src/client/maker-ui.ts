type Tone = "ok" | "info" | "warn" | "bad" | "neutral";

/** Badge markup matching StatusBadge.astro for rows built in the browser. `label` must be escaped. */
export function badgeHtml(tone: Tone, label: string, count = false): string {
  return `<span class="inventory-badge" data-tone="${tone}" data-compact${count ? ' data-variant="count"' : ""}><span class="inventory-badge-text">${label}</span></span>`;
}
