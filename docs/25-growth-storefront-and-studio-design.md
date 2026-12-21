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
  - Private Studio keeps the **six-link `InventoryNavbar.astro`** (hamburger below `900px`) by nesting new operator tools under existing `.segmented-nav` sub-tabs!

---

## 2. Storefront Experience: Soap Lines -> Scents -> Formats

### 2.1 `/goods` — Collection Shelf with Soap Line Discovery

Today `/goods` (`src/pages/goods/index.astro`) lists all active soap products in one flat grid plus a lower _Seasonal & Next-Batch Radar_ section. With multiple scents across six base formulas, `/goods` upgrades to a clean two-tier discovery experience:

1. **"Explore by Soap Line" Strip (above the shelf, rendered only when >= 1 published `product_lines` exists)**:
   - Compact tactile cards for each published base line:
     - **The True Soap** — _Distilled water & local beeswax base_ (`N scents in stock`)
     - **Coconut Milk Soap** — _Creamy coconut milk, shea & mango butter_ (`N scents in stock`)
     - **Goat Milk Soap** — _Gentle goat milk base_ (`Coming soon` / `N scents`)
     - **Tallow Soap** — _Traditional tallow bar_
     - **Design Soaps** — _Artisan swirl & sculpted pours_
     - **Raging Alcoholic** — _Craft beer, wine & spirit infusions_
   - Clicking a line card opens `/goods/lines/[slug]` (a clean crawlable SEO page!) or filters the shelf inline with `?line=<slug>` (working cleanly even with JavaScript disabled!).
   - Each card surfaces **direct scent pill shortcuts** (e.g., `Vanilla & Tonka`, `Peppermint`, `Cinnamon`) so repeat shoppers jump straight to their favorite bar in one tap.
2. **Upgraded Search & Bundle Callout**:
   - Search (`?q=`) indexes `line.title`, `product.title`, `scent_label`, `summary`, `ingredients`, and `variant.label` (closing the current gap at `src/pages/goods/index.astro:84-93`).
   - Subtle, honest merchandising callout above the soap grid when a bundle promotion is active: _"Mix & match any 3 full-size 4 oz bars for $25 — applied automatically in your cart."_

### 2.2 `/goods/lines/[slug]` — Dedicated Soap Line Page

- **Hero**: Line name, base-formula story (why distilled water vs. coconut milk vs. goat milk vs. tallow feels different on skin), and shared base-formula highlights.
- **Scent Shelf**: Reuses `ProductCard.astro` with full Golden Apothecary scent chips, sensory meters (read from `products.merchandising` with fallback), format quick-add (`4 oz Bar` / `4 oz Wolf Mold`), and truthful live stock pills.
- **Breadcrumb**: `Home / Goods / The True Soap`.

### 2.3 `/goods/[slug]` — Scent Detail Page with Sibling Scent Switcher

Preserves `ProductGallery.astro`, `AddToCart.astro`, `ProductProfile.astro`, and `ProductIngredients.astro`, adding one high-conversion improvement:

- **Same-Line Scent Switcher**: Right above _"Choose your format"_, when a product belongs to a `product_lines` group with `>= 2` published scents, display compact accessible link pills:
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
  1. Pre-filled soap, scent and format ("The True Soap · Vanilla & Tonka · 4 oz Bar")
     (or explicitly select the soap, then its scent and format if known)
  2. How did you use the bar most often? [Direct on skin] [Washcloth / rag] [Loofah] [Hand wash] [Mixed]
  3. Days from first use until used up, estimated uses before it ran out, and storage.
     Count each shower, bath, or handwashing session as one use.
  4. Quick 1–10 sliders/radios:
       - Skin comfort & gentleness (1–10)
       - Lather richness (1–10)
       - Scent strength (1–10)
       - Overall satisfaction (1–10)
  5. Would you buy / recommend?  [Yes] [Maybe] [No]  + Optional note on what to keep or change (<= 500 chars)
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

- In both Samples and Growth, **Compare soaps** uses stored product and variant IDs plus the reported wash method. It shows response counts, median days and washes, and average comfort, lather, scent strength, and overall satisfaction. Feedback without a variant is reported separately. Use the counts and compare similar routines; the results are self-reported, and stronger scent is not necessarily preferable.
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
  - The server validates the active code, sets the signed 30-day `HttpOnly; SameSite=Lax` cookie `hive_ref`, and redirects to `/goods?view=in-stock&ref=applied`. Friends start with soaps they can buy, and the destination URL does not include the raw referral code.
  - `/goods` displays a warm, dismissible Golden Apothecary welcome ribbon: _"Welcome from a True Hive friend! 25% off your first bar is ready in your cart (your friend earns a free bar when you order)."_
  - If an invalid or expired code is visited, redirects cleanly to `/goods` with a polite neutral message (no 500 error, no enumeration oracle!).

### 4.3 Cart Quote, Bundles & Voucher UX (`/cart`)

Upgrades `src/pages/cart.astro` cleanly without clutter:

1. **Automatic Bundle Nudge**: If cart holds 2 eligible 4 oz bars while a `3 for $25` bundle is active, show a calm inline helper: _"Add 1 more 4 oz bar to unlock the 3-for-$25 bundle!"_
2. **Collapsible "Promo, Referral, or Free Bar Code" Input**:
   - Pre-populates automatically when `hive_ref` cookie is active or a reward voucher was clicked from `/rewards`.
   - Calls `POST /api/cart/quote` so **server-authoritative** line breakdown displays clearly before Stripe redirect:
     - Merchandise Subtotal: `$36.00`
     - Discount (`3-for-$25 Soap Bundle`): `−$11.00`
     - Estimated Tax: _"Calculated at checkout"_ (or itemized once Stripe Tax is active)
     - **Total**: **`$25.00`**
3. **Standalone `$0` Free Bar Checkout Path**:
   - When cart contains 1 eligible bar + active Free Bar Voucher resulting in `$0.00` total (and Owner Decision `G-DEC-03` selects Option A), the button switches cleanly to **"Confirm Free Reward Pickup ($0.00)"** -> reserves & commits stock atomically -> redirects straight to `/checkout/return` for standard **Local Pickup Scheduling**!

---

## 5. Private Studio Integration

The original design used eight top-level links. `InventoryNavbar.astro` now groups
pickup appointments under Orders and location setup under Store settings, leaving
six top-level links (`Products | Supplies | Orders | History | Store settings |
Team board`). Operator workspaces use the shared `.segmented-nav` sub-tab
pattern (styled once in `src/styles/inventory-controls.css`) established in
`docs/23-two-tier-inventory-plan.md`:

| Existing Top Nav                        | New / Extended Sub-Tabs & Routes                                                                                                                                                                                                                     | Operator Capabilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Products** (`/inventory/products`)    | Product list and `/inventory/products/[key]` (no separate Soap lines page is implemented; planned)                                                                                                                                                   | Create/edit Soap Lines (_The True Soap_, _Coconut Milk_, etc.), base story, display order, and optional `base_recipe_template`; assign `line_key`, `scent_label`, and `merchandising` inside `/inventory/products/[key]`.                                                                                                                                                                                                                                                                                                                                 |
| **Orders** (`/inventory/orders`)        | Tabs: `Online orders` \| `Pickups` \| `Stand sales` \| **`Samples`** (`/inventory/sales/samples`) \| **`Growth`** (`/inventory/growth`, which also hosts the loyalty and referral rules)                                                             | Log gifted sample bars (deducting real stock + linking `production_batches.id`), inspect longevity feedback table by wash method & cure age, view 30/60-day retention & referral cohorts, manage Ambassadors, and lookup customer Hive Points. The Growth page has three in-page sections (Performance, Ambassadors, Rules and lookup); rules are entered as percent and dollars and still stored as basis points and cents, and the lookup takes a referral code or the start of an email (an email hash is still accepted but not mentioned in the UI). |
| **Store settings** (`/inventory/store`) | Tabs: `Checkout` \| `Locations & pickup` \| **`QR cards`** (`/inventory/growth/cards`)                                                                                                                                                               | Toggle `FIRST25` / `3 for $25` under Checkout and print 10-up 3.5"×2" business / QR insert cards!                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **History** (`/inventory/history`)      | Tabs `Products` \| `Supplies`, then filter pills on `MovementHistory.astro`: `All types` \| `Order pickups` \| `Stand sales` \| `Batch pours` \| `Curing discards` \| `Gifted samples` \| `Loyalty rewards` \| `Referral rewards` \| `Manual counts` | Filter append-only stock audit log cleanly by `movement_type` (`gifted_sample`, `referral_redemption`, `loyalty_redemption`).                                                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 6. Physical Collateral: Printable Business Cards & Soap Insert QR Sheets

Reusing the zero-dependency print workflow proven in `src/server/barcodes.ts` and `src/pages/inventory/products/[key]/labels.astro` (`@media print` CSS grid + local server-side SVG QR generation — zero remote QR APIs!):

### Standard Format

- **Card size**: Standard US **3.5" × 2.0"** (matches Avery 8871 / 5371 10-up US Letter sheets AND Vistaprint/Moo print specs).
- **Three Selectable Back-Side Templates** (generated in `/inventory/growth/cards`):
  1. **General Brand & First-Bar Card** _(hand out at markets or include in bags)_:
     - Front: The True Hive honeycomb mark, _"Small-Batch Soaps & Local Apiary · Madisonville, TN"_, `thetruehive.com`, confirmed phone & social handles.
     - Back: QR opens `/goods?promo=FIRST25`, or carries the custom public promo code printed on the card. The shop remembers it for that tab and prefills the cart, where the normal quote checks eligibility. Removing the code clears the saved offer. Reprint older cards that link to `/goods` without a code.
  2. **Tester Evaluation Insert Card** _(tucked right inside each gifted sample bar)_:
     - Back: Pre-coded SVG QR -> `https://thetruehive.com/feedback?s=<SAMPLE_CODE>` + _"Thanks for testing this small-batch bar! Scan when finished (60 sec) to tell us how it held up and unlock +50 Hive Points + your friend referral link."_
  3. **Ambassador Referral Card** _(give 3–5 cards to each close friend/family ambassador to hand out)_:
     - Back: Pre-coded SVG QR -> `https://thetruehive.com/r/<AMBASSADOR_CODE>` + _"Gifted by a friend! Scan for 25% off your first True Hive soap bar (your friend earns a free bar when you order)."_

---

## 7. Prototype-First Verification Gate (`G1`)

Before wiring production migrations or Astro pages, story `G1` ships a self-contained, fictional, memory-only Private Studio prototype at `prototypes/growth-engine/` (registered in `scripts/private-studio.mjs` and `publishing.json` with Playwright visual & axe verification at `390×844` and `1440×900`):

1. Storefront Soap Line shelf -> Line detail -> Scent switcher mockup.
2. Mobile-first QR Tester Feedback form + Thank-You Ambassador card.
3. 5-Cell Honeycomb Loyalty Card (demonstrating `0 pts` vs `50 pts` endowed progress vs `500 pts` ready-to-redeem states).
4. Cart with `3-for-$25` bundle calculation + `25% off` referral quote + `$0` free-bar toggle.
5. Private Studio Growth & Longevity tab + Printable 3.5"×2" QR Business Card print preview.
