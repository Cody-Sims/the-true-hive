# Specification: Two-Tier Soap Inventory, Recipes, Production Batches & AI Workflows

Status: **design review and interactive prototype active; production schema, APIs, and AI adapter planned in GitHub Epic [#67](https://github.com/Cody-Sims/the-true-hive/issues/67)**. No real inventory, recipe, or AI provider call is connected in this memory-only studio prototype.

- [Open integrated workspace prototype (Products)](../prototypes/two-tier-inventory/index.html?view=products) _(mobile-first card rows, native inspector dialog sheet, and thumb-friendly Stand Sales steppers)_
- [Try Raw Supplies &amp; Restock ledger](../prototypes/two-tier-inventory/index.html?view=supplies)
- [Try Soap Batches &amp; Curing queue](../prototypes/two-tier-inventory/index.html?view=batches)
- [Try Stand Sales &amp; Handwritten Tally Photo OCR](../prototypes/two-tier-inventory/index.html?view=sales)
- [Try AI Quick Entry &amp; Preview confirmation](../prototypes/two-tier-inventory/index.html?view=assistant)

## Core problem solved

The primary operational pain point is estimating raw soap-making supplies by eye (for example, eyeballing a half-full jug of coconut oil) and running out mid-batch. This specification extends The True Hive's existing PostgreSQL finished-goods inventory (`products`, `product_variants`, `inventory_levels`, `inventory_movements`) with an exact-mass raw supplies ledger (`supply_items`, `supply_movements`), private soap recipes, atomic batch deductions with optional curing holds, in-person stand sales reconciliation, and preview-only AI workflows powered by low-cost open-source models.

## How this integrates with the existing inventory system

`InventoryNavbar.astro` keeps **six** top-level links. This plan added `Supplies`; Pickups and Locations were later grouped under Orders and Store settings (they were never part of the final navbar), and the menu collapses into the hamburger at `900px` (`INVENTORY_MENU_BREAKPOINT_PX` in `src/components/admin/workspace-links.ts`):

`Products` | **`Supplies`** | `Orders` | `History` | `Store settings` | `Team board`

Sub-pages use one shared tab bar (`WorkspaceTabs.astro`): Orders = Online orders / Pickups / Stand sales / Samples / Growth; History = Products / Supplies; Store = Checkout / Locations & pickup / QR cards. On phones the open menu lists the active section's sub-pages under the six links, and the tab bar leads the page content (above the breadcrumb) and stays pinned to the top of the viewport while scrolling (`inventory-shell.css`; `--inventory-sticky-top` is the offset other sticky layers and scroll anchors must clear).

| Top nav destination            | Routes under it                                                                                                | Integration into existing components                                                                                                                                                                                                                                                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Products**                   | `/inventory/products`, `/inventory/products/[key]`, `/inventory/products/new`                                  | Preserves `InventoryWorkspace.astro` shelves, `Quantities`, and `CountForm`. Adds only `New product` to `slot="page-actions"` (batches and AI quick entry live under Supplies), surfaces formula readiness and curing counts in `Unavailable`, and adds **05 Formula &amp; recipe (private)** inside `/inventory/products/[key]` alongside `IngredientTools.astro`. |
| **Supplies** _(new)_           | `/inventory/supplies`, `/inventory/batches`, `/inventory/assistant`                                            | Reuses the shelf + right-inspector UX for raw materials, paired with `.segmented-nav` sub-tabs across **Raw supplies**, **Batches &amp; curing**, and **AI quick entry**.                                                                                                                                                                                           |
| **Orders**                     | `/inventory/orders`, `/inventory/pickups`, `/inventory/sales`, `/inventory/sales/samples`, `/inventory/growth` | Preserves the existing **Online orders** table and pairs it via shared workspace tabs with **Pickups**, **Stand sales** (and **Samples**, **Growth**): stand sales cover manual tally, AI text and handwritten tally photo OCR, so online holds and commitments remain visibly protected.                                                                           |
| **History**                    | `/inventory/history`, `/inventory/supplies/history`                                                            | Preserves `MovementHistory.astro` and adds a **Products \| Supplies** ledger switch plus Batch / Stand sale attribution badges.                                                                                                                                                                                                                                     |
| **Store settings, Team board** | `/inventory/store`, `/inventory/locations`, `/inventory/growth/cards`; `/team-sprint`                          | Pickups live under Orders and Locations & pickup under Store settings; storage locations feed Batches and Stand Sales automatically.                                                                                                                                                                                                                                |

## Confirmed architectural decisions

1. **Exact integer mass storage (`bigint` milligrams)**: Canonical weights use integer milligrams (`1 g = 1,000 mg`, `1 oz = 28.349523125 g`) alongside original `entered_quantity` and `entered_unit` (`g` or `oz`), avoiding floating-point drift while preserving original user-entered units.
2. **Strict zero-floor supply blocking**: `supply_items.on_hand_mg >= 0` is enforced at both service and PostgreSQL `CHECK` levels. Logging a batch with insufficient raw material rolls back cleanly (`409 INSUFFICIENT_SUPPLY`) with structured per-supply shortage amounts until restocked.
3. **Direct `on_hand` default with optional curing hold**: New soap batches enter sellable `on_hand` immediately by default, or optionally increment `inventory_levels.unavailable` until an explicit idempotent **Release cured batch** action runs (supporting optional damaged/discarded bar counts).
4. **Product recipes + variant `recipe_bar_equivalent`**: One private formula attaches to `product_key` (default `10` × `4 oz` bars/loaf), while multi-variant soaps like `the-true-soap` (`4 oz Bar` and `4 oz Wolf`) map via `recipe_bar_equivalent` (`1.0` default) and support multi-variant pours. Private recipe weights never leak into `/api/catalog` or public `products.ingredients`.
5. **Provider-agnostic OpenAI-compatible AI adapter (`AI_WORKFLOWS_ENABLED=false` default)**: Because Render runs on `0.5c-512mb`, low-cost open-source text and vision models (OpenRouter, Groq, Together AI, Cloudflare Workers AI) run over Node 24 `fetch`. The AI never mutates PostgreSQL and never performs final arithmetic; deterministic server code computes every conversion and stock projection, and human confirmation commits through standard idempotent APIs.

## Baseline recipe reference ("The True Soap")

1 loaf = 10 × 4 oz bars:

| Ingredient  | Per Loaf (oz) | Per Bar (oz) | Per Loaf (g) | Per Bar (g) | Canonical Per Loaf (mg) |
| ----------- | ------------: | -----------: | -----------: | ----------: | ----------------------: |
| Avocado Oil |         12.60 |        1.260 |        357.2 |       35.72 |                 357,204 |
| Palm Oil    |          6.72 |        0.672 |        190.5 |       19.05 |                 190,509 |
| Coconut Oil |          6.16 |        0.616 |        174.6 |       17.46 |                 174,633 |
| Castor Oil  |          1.70 |        0.170 |         48.2 |        4.82 |                  48,194 |
| Beeswax     |          0.84 |        0.084 |         23.8 |        2.38 |                  23,814 |

## Implementation roadmap (Milestone #1)

- **Wave 1 (Parallel)**: `#79` Private Studio UI prototypes, `#69` pure domain `g`/`oz` and loaf-to-bar math, `#68` migration `010` + least-privilege DB guards.
- **Wave 2 (Parallel)**: `#72` Supplies ledger &amp; UI, `#70` Recipe mapping &amp; capacity, `#73` Atomic stand sales ledger &amp; UI.
- **Wave 3 (Parallel)**: `#74` Production batch logging, zero-floor deductions &amp; curing release, `#75` OpenAI-compatible AI adapter &amp; `sharp` tally-photo sanitizer.
- **Wave 4 (Parallel)**: `#76` Conversational AI product/batch entry &amp; preview, `#77` AI text + handwritten tally photo OCR stand sales.
- **Wave 5 (Gate)**: `#78` Initial setup checklist, "The True Soap" Playwright + axe E2E proof, and operations/grant runbooks.
