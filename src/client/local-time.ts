/*
 * Rewrites server-rendered pickup times into the viewer's own time zone.
 *
 *   <time datetime="2026-12-19T19:00:00Z" data-pickup-start="2026-12-19T19:00:00Z"
 *         data-pickup-end="2026-12-19T19:30:00Z" data-site-zone="America/New_York">
 *     Sat, Dec 19 · 2:00–2:30 PM            <- no-JS text, already without offsets
 *   </time>
 *
 * data-pickup-end is optional (a single instant is shown without it). The
 * point's own clock, when it differs, goes in <span class="pickup-time-secondary">.
 * Idempotent: running again re-renders the same text.
 */
import {
  formatPickupInstant,
  formatPickupWindow,
  viewerZone,
} from "../domain/pickup-display.ts";

export function hydrateLocalTimes(root: ParentNode = document): void {
  const viewer = viewerZone();
  for (const node of root.querySelectorAll<HTMLElement>(
    "time[data-pickup-start]",
  )) {
    const start = node.dataset["pickupStart"] ?? "";
    const end = node.dataset["pickupEnd"];
    const zone = node.dataset["siteZone"] ?? "";
    if (!Number.isFinite(Date.parse(start)) || !zone) continue;
    const parts =
      end && Number.isFinite(Date.parse(end))
        ? formatPickupWindow(start, end, zone, viewer)
        : formatPickupInstant(start, zone, viewer);
    const children: (Node | string)[] = [parts.primary];
    if (parts.secondary) {
      const line = node.ownerDocument.createElement("span");
      line.className = "pickup-time-secondary";
      line.style.display = "block";
      line.textContent = parts.secondary;
      children.push(line);
    }
    node.replaceChildren(...children);
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", () => hydrateLocalTimes(), {
      once: true,
    });
  else hydrateLocalTimes();
}
