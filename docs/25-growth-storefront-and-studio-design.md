# UX & Design Specification: Storefront Soap Lines, Feedback Loop, Loyalty Card, Studio Tabs & Print Collateral

Date: 2026-12-14  
Baseline: Golden Apothecary (`src/styles/golden.css`, `origin/main` `81d83d3`) & 8-link Private Studio (`InventoryNavbar.astro`)  
Status: **implemented (Soap Lines `#86` retired per owner decision — existing Golden Apothecary storefront UI preserved with an icon-only OS-default theme toggle, responsive viewport-fitting product cards, full-bleed hero glow, and cart promotions/payments enabled)**

Related planning documents:
- [Growth Engine Architecture & Data Model](24-growth-loyalty-referrals-architecture.md)
- [Live Stripe Payments Readiness & Audit](26-live-payments-readiness-and-roadmap.md)
- [Customer Website Redesign & Golden Apothecary Plan](22-customer-website-redesign-plan.md)
- [Two-Tier Soap Inventory Plan](23-two-tier-inventory-plan.md)

---

## 1. Design Principles & Visual Continuity

Every customer and operator screen extends the approved **Golden Apothecary** palette, typography, tactile spacing, and accessibility bar (`WCAG 2.1 AA`, `>= 44×44px` tap targets, zero horizontal overflow at `390×844` and `1440×900`, zero critical/serious `@axe-core/playwright` violations):

- **Honest, ethical persuasion**: Use positive behavioral design (visible honeycomb progress, clear bundle savings, genuine friend-to-friend referral benefits) — **never** fake countdown timers, fabricated stock scarcity, hidden fees, or undisclosed gifted reviews (`REQUIRED_PERMISSIONS.md` exclusion list).
- **Mobile-first for real-world touchpoints**: Most tester feedback questionnaires and ambassador referrals start from a **physical soap bar or business card QR code scanned on a phone** in a bathroom, kitchen, or farmers market! Every public flow must feel effortless in under 60 seconds on a `390px` viewport.
- **Zero navigation bloat**:
  - Public header preserves the owner-approved compact **Store / Services / About us** structure (`AP-21`), adding a single subtle **Rewards** link inside the Store section / footer rather than crowding the top header!
  - Private Studio preserves the **8-link `InventoryNavbar.astro` desktop budget** (`1180px` breakpoint) by nesting new operator tools under existing `.inventory-stock-filters` sub-tabs!

---

## 2. Storefront Experience: Soap Lines -> Scents -> Formats

### 2.1 `/goods` — Collection Shelf with Soap Line Discovery

Today `/goods` (`src/pages/goods/index.astro`) lists all active soap products in one flat grid plus a lower *Seasonal & Next-Batch Radar* section. With multiple scents across six base formulas, `/goods` upgrades to a clean two-tier discovery experience:

1. **"Explore by Soap Line" Strip (above the shelf, rendered only when >= 1 published `product_lines` exists)**:
   - Compact tactile cards for each published base line:
     - **The True Soap** — *Distilled water & local beeswax base* (`N scents in stock`)
     - **Coconut Milk Soap** — *Creamy coconut milk, shea & mango butter* (`N scents in stock`)
     - **Goat Milk Soap** — *Gentle goat milk base* (`Coming soon` / `N scents`)
     - **Tallow Soap** — *Traditional tallow bar*
     - **Design Soaps** — *Artisan swirl & sculpted pours*
     - **Raging Alcoholic** — *Craft beer, wine & spirit infusions*
   - Clicking a line card opens `/goods/lines/[slug]` (a clean crawlable SEO page!) or filters the shelf inline with `?line=<slug>` (working cleanly even with JavaScript disabled!).
   - Each card surfaces **direct scent pill shortcuts** (e.g., `Vanilla & Tonka`, `Peppermint`, `Cinnamon`) so repeat shoppers jump straight to their favorite bar in one tap.
2. **Upgraded Search & Bundle Callout**:
   - Search (`?q=`) indexes `line.title`, `product.title`, `scent_label`, `summary`, `ingredients`, and `variant.label` (closing the current gap at `src/pages/goods/index.astro:84-93`).
   - Subtle, honest merchandising callout above the soap grid when a bundle promotion is active: *"Mix & match any 3 full-size 4 oz bars for $25 — applied automatically in your cart."*

### 2.2 `/goods/lines/[slug]` — Dedicated Soap Line Page

- **Hero**: Line name, base-formula story (why distilled water vs. coconut milk vs. goat milk vs. tallow feels different on skin), and shared base-formula highlights.
- **Scent Shelf**: Reuses `ProductCard.astro` with full Golden Apothecary scent chips, sensory meters (read from `products.merchandising` with fallback), format quick-add (`4 oz Bar` / `4 oz Wolf Mold`), and truthful live stock pills.
- **Breadcrumb**: `Home / Goods / The True Soap`.

### 2.3 `/goods/[slug]` — Scent Detail Page with Sibling Scent Switcher

Preserves `ProductGallery.astro`, `AddToCart.astro`, `ProductProfile.astro`, and `ProductIngredients.astro`, adding one high-conversion improvement:
- **Same-Line Scent Switcher**: Right above *"Choose your format"*, when a product belongs to a `product_lines` group with `>= 2` published scents, display compact accessible link pills:
  - `Base: The True Soap` -> `[Vanilla & Tonka (current)] [Peppermint] [Cinnamon]`
  - Clicking another scent navigates cleanly to `/goods/the-true-peppermint-soap` while keeping each scent's unique photo, ingredient label, recipe, and URL intact!

---

## 3. Tester Feedback Questionnaire (`/feedback`)

### Journey: Physical Soap Bar -> Scan QR on Card -> 60-Second Survey -> Reward + Ambassador Share

```text
[Tester finishes bar]
        |  (scans QR on business card / soap sleeve insert)
        v
[/feedback?s=SMP-4K9R]
  1. Pre-filled Soap & Scent pill ("The True Soap — Vanilla & Tonka · 4 oz Bar")
     (or clean dropdown picker if visited directly without ?s=)
  2. How did you use it?  [Direct on skin] [Washcloth / rag] [Loofah] [Hand wash] [Mixed]
  3. How long did it last?  [ __ Days ]   [ __ Est. washes ]   + Storage: [Draining dish | Wet ledge | Sink]
  4. Quick 1–10 sliders/radios:
       - Skin comfort & gentleness (1–10)
       - Lather richness (1–10)
       - Scent strength (1–10)
       - Overall satisfaction (1–10)
  5. Would you buy / recommend?  [Yes] [Maybe] [No]  + Optional short note (<= 500 chars)
  6. Optional Email (to credit +50 Hive Points & receive personal referral link)
     + Explicit opt-in checkbox (unchecked by default):
       [ ] "You may quote my anonymous feedback on thetruehive.com (labeled as a gifted sample)"
        |
        v  (Submit -> POST /api/feedback)
[Thank-You & Ambassador Activation Card]
  - "+50 Hive Points added! (Halfway to your first honeycomb cell)"
  - Optional First-Bar 25% Off code: "TRY25-XXXX" (1-click Copy / Shop Now)
  - "Loved the bar? Share The True Hive with friends:"
      [ https://thetruehive.com/r/HIVE-7K4M ]  [Copy Link]  [Share]
      "Friends get 25% off their first bar — and you earn a free bar when they order."
```

### UX & Accessibility Details
- All numeric inputs use `inputmode="numeric"` for effortless phone entry.
- 1–10 ratings use accessible segmented radio controls (keyboard arrow navigable, visible focus ring) rather than fussy tiny mobile sliders.
- Honest FTC copy: submitting a 2/10 rating gives the exact same thank-you bonus as a 10/10 rating — zero review-gating!

---

## 4. Loyalty Rewards & Referral UX (`/rewards`, `/r/[code]`, `/checkout/return`, `/cart`)

### 4.1 The 5-Cell Honeycomb Progress Card (Visual Design)

Rendered with crisp inline SVG (zero external icon fonts) on `/checkout/return` and `/rewards`:

```text
  YOUR HIVE REWARDS — 250 / 500 Hive Points (Halfway there!)
  ┌──────┐  ┌──────┐  ┌──────┐  ┌──────┐  ┌──────┐
  │ 100  │  │ 100  │  │  50  │  │  --  │  │  --  │   ->  [ FREE 4 oz BAR ]
  │ FULL │  │ FULL │  │ HALF │  │ OPEN │  │ OPEN │       at 500 pts
  └──────┘  └──────┘  └──────┘  └──────┘  └──────┘
  "Each full-size bar earns 100 Hive Points. Fill all 5 honeycomb cells for a free bar!"
  [ Redeem Free Bar (unlocks at 500 pts) ]   •   History: +50 Tester Feedback · +200 Order #...
```

- **Why this works visually**:
  - A tester who submits feedback sees Cell 1 **half-filled gold (`50/500`)** immediately — triggering the **Endowed Progress Effect** before they've even bought their first bar!
  - Every paid bar fills a full hexagonal cell (`+100`), activating the **Goal-Gradient Hypothesis** as cells 3, 4, and 5 glow gold.
  - At `>= 500 pts`, a prominent primary CTA **"Claim Your Free Bar Voucher"** mints a single-use `FREE-...` voucher code and offers a 1-click **"Apply to Cart"** or **"Pick Your Free Bar Now"** button.

### 4.2 Referral Landing (`/r/[code]`) & Share Panel

- Visiting `https://thetruehive.com/r/HIVE-7K4M`:
  - Server validates code exists and is active, sets signed 30-day `HttpOnly; SameSite=Lax` cookie `hive_ref`, and `302` redirects to `/goods?ref=applied` (stripping the raw code from browser history/referer cleanly!).
  - `/goods` displays a warm, dismissible Golden Apothecary welcome ribbon: *"Welcome from a True Hive friend! 25% off your first bar is ready in your cart (your friend earns a free bar when you order)."*
  - If an invalid or expired code is visited, redirects cleanly to `/goods` with a polite neutral message (no 500 error, no enumeration oracle!).

### 4.3 Cart Quote, Bundles & Voucher UX (`/cart`)

Upgrades `src/pages/cart.astro` cleanly without clutter:
1. **Automatic Bundle Nudge**: If cart holds 2 eligible 4 oz bars while a `3 for $25` bundle is active, show a calm inline helper: *"Add 1 more 4 oz bar to unlock the 3-for-$25 bundle!"*
2. **Collapsible "Promo, Referral, or Free Bar Code" Input**:
   - Pre-populates automatically when `hive_ref` cookie is active or a reward voucher was clicked from `/rewards`.
   - Calls `POST /api/cart/quote` so **server-authoritative** line breakdown displays clearly before Stripe redirect:
     - Merchandise Subtotal: `$36.00`
     - Discount (`3-for-$25 Soap Bundle`): `−$11.00`
     - Estimated Tax: *"Calculated at checkout"* (or itemized once Stripe Tax is active)
     - **Total**: **`$25.00`**
3. **Standalone `$0` Free Bar Checkout Path**:
   - When cart contains 1 eligible bar + active Free Bar Voucher resulting in `$0.00` total (and Owner Decision `G-DEC-03` selects Option A), the button switches cleanly to **"Confirm Free Reward Pickup ($0.00)"** -> reserves & commits stock atomically -> redirects straight to `/checkout/return` for standard **Local Pickup Scheduling**!

---

## 5. Private Studio Integration (Preserving the 8-Link `InventoryNavbar`)

`InventoryNavbar.astro` currently holds 8 top-level links (`Products | Supplies | Orders | Pickups | Locations | History | Store settings | Team board`) calibrated to fit cleanly above `1180px` without wrapping or horizontal overflow. **We add ZERO new top-level links**, attaching all new operator tools cleanly via the existing `.inventory-stock-filters` sub-tab pattern established in `docs/23-two-tier-inventory-plan.md`:

| Existing Top Nav | New / Extended Sub-Tabs & Routes | Operator Capabilities |
|---|---|---|
| **Products** (`/inventory/products`) | Sub-tabs: `All products` \| **`Soap lines`** (`/inventory/products/lines`) | Create/edit Soap Lines (*The True Soap*, *Coconut Milk*, etc.), base story, display order, and optional `base_recipe_template`; assign `line_key`, `scent_label`, and `merchandising` inside `/inventory/products/[key]`. |
| **Orders** (`/inventory/orders`) | Sub-tabs: `Online orders` \| `Stand sales` \| **`Samples & testers`** (`/inventory/sales?tab=samples`) \| **`Growth & loyalty`** (`/inventory/growth`) | Log gifted sample bars (deducting real stock + linking `production_batches.id`), inspect longevity feedback table by wash method & cure age, view 30/60-day retention & referral cohorts, manage Ambassadors, and lookup customer Hive Points. |
| **Store settings** (`/inventory/store`) | Cards: `Checkout availability` \| **`Promotions & bundles`** \| **`Loyalty & referral rules`** \| **`Printable QR cards`** (`/inventory/growth/cards`) | Toggle `FIRST25` / `3 for $25`, tune `growth_settings` knobs (`min_qualifying_referral_minor`, monthly cap, feedback bonus), and print 10-up 3.5"×2" business / QR insert cards! |
| **History** (`/inventory/history`) | Filter pills on `MovementHistory.astro`: `All` \| `Orders` \| `Stand sales` \| `Batches` \| **`Samples & rewards`** | Filter append-only stock audit log cleanly by `movement_type` (`gifted_sample`, `referral_redemption`, `loyalty_redemption`). |

---

## 6. Physical Collateral: Printable Business Cards & Soap Insert QR Sheets

Reusing the zero-dependency print workflow proven in `src/server/barcodes.ts` and `src/pages/inventory/products/[key]/labels.astro` (`@media print` CSS grid + local server-side SVG QR generation — zero remote QR APIs!):

### Standard Format
- **Card size**: Standard US **3.5" × 2.0"** (matches Avery 8871 / 5371 10-up US Letter sheets AND Vistaprint/Moo print specs).
- **Three Selectable Back-Side Templates** (generated in `/inventory/growth/cards`):
  1. **General Brand & First-Bar Card** *(hand out at markets or include in bags)*:
     - Front: The True Hive honeycomb mark, *"Small-Batch Soaps & Local Apiary · Madisonville, TN"*, `thetruehive.com`, confirmed phone & social handles.
     - Back: Crisp SVG QR -> `https://thetruehive.com/goods` + *"25% off your first bar — use code FIRST25 at checkout · Earn a free bar every 5 bars!"*
  2. **Tester Evaluation Insert Card** *(tucked right inside each gifted sample bar)*:
     - Back: Pre-coded SVG QR -> `https://thetruehive.com/feedback?s=<SAMPLE_CODE>` + *"Thanks for testing this small-batch bar! Scan when finished (60 sec) to tell us how it held up and unlock +50 Hive Points + your friend referral link."*
  3. **Ambassador Referral Card** *(give 3–5 cards to each close friend/family ambassador to hand out)*:
     - Back: Pre-coded SVG QR -> `https://thetruehive.com/r/<AMBASSADOR_CODE>` + *"Gifted by a friend! Scan for 25% off your first True Hive soap bar (your friend earns a free bar when you order)."*

---

## 7. Prototype-First Verification Gate (`G1`)

Before wiring production migrations or Astro pages, story `G1` ships a self-contained, fictional, memory-only Private Studio prototype at `prototypes/growth-engine/` (registered in `scripts/private-studio.mjs` and `publishing.json` with Playwright visual & axe verification at `390×844` and `1440×900`):
1. Storefront Soap Line shelf -> Line detail -> Scent switcher mockup.
2. Mobile-first QR Tester Feedback form + Thank-You Ambassador card.
3. 5-Cell Honeycomb Loyalty Card (demonstrating `0 pts` vs `50 pts` endowed progress vs `500 pts` ready-to-redeem states).
4. Cart with `3-for-$25` bundle calculation + `25% off` referral quote + `$0` free-bar toggle.
5. Private Studio Growth & Longevity tab + Printable 3.5"×2" QR Business Card print preview.
