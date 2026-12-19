# Architecture & Data Model: Growth Engine, Soap Lines, Sampling, Referrals & Loyalty

Date: 2026-12-14  
Baseline: `origin/main` (`81d83d3`, Astro 7 + Node 24 + Neon PostgreSQL on Render `0.5c-512mb`)  
Status: **implemented (Soap Lines `#86` retired per owner decision — soaps remain standard products & variants; `product_lines`, `line_key`, `scent_label`, and `eligible_line_key` were removed from migration `013` and runtime)**

Related planning documents:
- [Storefront, Studio & Physical Collateral UX Design](25-growth-storefront-and-studio-design.md)
- [Live Stripe Payments Readiness & Audit](26-live-payments-readiness-and-roadmap.md)
- [Two-Tier Soap Inventory, Recipes & AI Workflows](23-two-tier-inventory-plan.md)
- [Secure Inventory Admin & Connected Checkout](15-inventory-admin-and-commerce.md)
- [Decisions & Risks](05-decision-register.md)

---

## 1. Executive Objective

Extend The True Hive's existing Golden Apothecary storefront and two-tier PostgreSQL inventory system with a cohesive, self-hosted **Growth, Brand-Hierarchy, and Retention Engine** designed for a small-batch Madisonville, Tennessee soap maker:

1. **Three-Level Soap Brand Architecture (`Soap Lines -> Scents -> Formats`)**: Organize soaps around clear flagship base lines (*The True Soap* distilled-water base, *Coconut Milk Soap*, *Goat Milk Soap*, *Tallow Soap*, *Design Soaps*, *Raging Alcoholic*) while keeping SKU-level stock, barcodes, and private loaf-to-bar recipes (`migrations/010_supplies_recipes_batches.sql`) completely intact.
2. **Audited Sample / Tester Distribution & Performance Questionnaire Loop**: Track gifted evaluation bars against exact stock and production batches (`production_batches.id`), collect real-world wash longevity and comfort telemetry across usage styles (direct-on-skin, washcloth/rag, hand washing, drainage), and convert testers into repeat buyers and brand ambassadors.
3. **Double-Sided Referral & Ambassador Engine (`Give 25% Off, Get a Free Bar`)**: Turn early testers, friends, family, and repeat buyers into trackable word-of-mouth advocates with strict anti-fraud rules, post-payment reward release, refund clawback, and FTC 16 CFR Part 255 disclosure compliance.
4. **Evidence-Backed Loyalty Rewards ("Hive Points" + 5-Cell Honeycomb Card)**: Retain existing buyers past the natural ~3–4 week soap depletion window using a psychologically optimal points-and-stamp hybrid grounded in peer-reviewed loyalty research.
5. **Server-Authoritative Promotions & Bundles Engine**: Support first-bar discounts (e.g., 25% off), multi-bar bundles (e.g., 3 for $25), and single-use free-bar reward vouchers with deterministic integer-cent pricing, anti-stacking guardrails, and exact Stripe Checkout verification.
6. **Zero-Tracker Cohort Analytics**: Measure 30/60-day retention rate, referral conversion rate, sample-to-feedback conversion, net CAC, and batch-level bar longevity directly from PostgreSQL—without adding third-party ad pixels or paid SaaS tools.

---

## 2. System Architecture Overview

```text
+-----------------------------------------------------------------------------------+
|                        PUBLIC STOREFRONT (https://thetruehive.com)                |
|                                                                                   |
|  /goods & /goods/lines/[slug]      /feedback?s=<sample>        /r/[code]          |
|  Soap Line -> Scent -> Format      QR Longevity Survey         Signed 30d Ref     |
|           |                                 |                   Cookie (hive_ref) |
|           v                                 v                       |             |
|  /cart (Server Quote: Promos,      POST /api/feedback               |             |
|   3-for-$25 Bundles, Vouchers)     -> Longevity DB + +50 pts        |             |
|           |                        -> Personal Ref Link             v             |
|           +-------------------------------+-------------------------+             |
|                                           |                                       |
|                   +-----------------------+-----------------------+               |
|                   | Paid Order (total >= 50c)                     | $0 Free Bar   |
|                   v                                               v               |
|    POST /api/checkout -> Stripe Hosted Checkout       POST /api/rewards/redeem    |
|    (Single-use exact amount_off Coupon + Tax)         (Atomic Voucher -> Paid)    |
|                   |                                               |               |
|                   v                                               |               |
|    POST /api/webhooks/stripe (Signed Event)                       |               |
|    - checkout.session.completed                                   |               |
|    - charge.refunded / dispute (Clawback)                         |               |
+-------------------------------------------------------------------+---------------+
                                    |                               |
                                    v                               v
+-----------------------------------------------------------------------------------+
|                POSTGRESQL AUTHORITATIVE ENGINE (Neon — Shared DB)                 |
|                                                                                   |
|  CATALOG HIERARCHY             GROWTH & LOYALTY LEDGERS        STOCK & ORDERS     |
|  - product_lines (NEW)         - customer_accounts (NEW)       - orders (012+)    |
|  - products (+line_key,        - loyalty_ledger (NEW, AO)      - order_lines      |
|    scent_label, merchandising) - referral_attributions (NEW)   - inventory_levels |
|  - product_variants (SKUs)     - sample_distributions (NEW,AO) - inventory_       |
|  - product_recipes (010)       - sample_feedback (NEW, AO)       movements (+type)|
|                                - promotions & reward_vouchers  - stand_sales (010)|
|  (AO = Append-Only trigger-enforced ledger; least-privilege ADMIN_DATABASE_URL)   |
+-----------------------------------------------------------------------------------+
                                    |
                                    v
+-----------------------------------------------------------------------------------+
|             PRIVATE STUDIO (/inventory/* — Google + TOTP MFA + CSRF)              |
|  - Soap Lines & Base Recipe Templates   - Sample Distribution & QR Card Sheets    |
|  - Promotions & Ambassador Management   - Growth, Retention & Longevity Metrics   |
+-----------------------------------------------------------------------------------+
```

### Preservation Invariants (Non-Negotiable)

All extensions strictly preserve existing `origin/main` invariants:

- **Single native application & database**: Astro 7 + TypeScript + Node 24 on Render (`0.5c-512mb`) + Neon PostgreSQL. No Shopify, Docker, paid loyalty SaaS, or third-party tracking scripts (`docs/05-decision-register.md` D2, D6, D18).
- **Least-privilege PostgreSQL roles**: `DATABASE_URL` remains strictly read-only for public catalog/line data; private customer emails, loyalty balances, feedback, vouchers, and referral records live exclusively behind `ADMIN_DATABASE_URL` with explicit table/column assertions in `src/server/auth/persistence.ts` (`checkAdminDatabaseAccess`).
- **Physical stock authority**: Every gifted sample bar and redeemed free reward bar deducts `inventory_levels.on_hand` strictly within `on_hand - held - committed - unavailable >= qty` and emits an append-only `inventory_movements` row (`ERRCODE '55000'` immutability trigger preserved).
- **Exact integer arithmetic**: All money stays in integer USD cents (`*_minor`), all raw supply mass stays in `bigint` milligrams (`010`), and all loyalty points stay in exact integers (`points_delta integer`).
- **Default-private routing**: `src/middleware.ts` and `src/server/auth/paths.ts` continue to deny-by-default; only explicitly whitelisted public customer routes (`/goods/lines/[slug]`, `/feedback`, `/r/[code]`, `/rewards`, `/api/feedback`, `/api/cart/quote`, `/api/rewards/*`) are exposed.

---

## 3. Research Synthesis: Loyalty Points Psychology, Referrals & Compliance

### 3.1 Loyalty Points Denomination & Progress Psychology

During product planning, the founders compared three economically identical "buy 5 bars, get 1 free" structures:
- **Model 1 (`5 bars = 1 point -> 1 point = free bar`)**
- **Model 2 (`1 bar = 1 point/stamp -> 5 points = free bar`)**
- **Model 3 (`Larger point scale, e.g., 100 pts/bar -> 500 pts = free bar`, paired with visual progress)**

Peer-reviewed consumer behavior literature provides clear empirical answers:

| Principle & Verified Source | Empirical Finding | Design Consequence for The True Hive |
|---|---|---|
| **Goal-Gradient Hypothesis** — Kivetz, Urminsky & Zheng (2006), *Journal of Marketing Research* | Customers accelerate repeat purchases as they perceive themselves closing the distance toward a reward. In a randomized café field study (108 participants), a 12-stamp card with 2 welcome stamps pre-filled finished in **12.7 days vs. 15.6 days** (~20% faster) than a blank 10-stamp card requiring the *exact same 10 purchases*. | **Eliminates Model 1 (`5 bars = 1 pt`)**: showing `0 points` after bars 1–4 creates a psychological dead zone with zero progress cue. Every bar must visibly advance the customer. |
| **Endowed Progress Effect** — Nunes & Drèze (2006), *Journal of Consumer Research*, 32(4) | People given an initial head start perceive a goal as *already underway* rather than unstarted. In a randomized car-wash field experiment, a 10-stamp card with **2 pre-applied stamps achieved ~34% completion vs. ~19% for a blank 8-stamp card**—nearly **2× completion** for identical effort. Must feel earned/meaningful rather than arbitrary inflation. | Grant a **meaningful non-zero head start** (e.g., **+50 Hive Points** for submitting a tester soap feedback questionnaire, or a welcome bonus on first verified order) so customers never stare at a cold `0%` bar. |
| **Medium Maximization** — Hsee, Yu, Zhang & Zhang (2003), *Journal of Consumer Research*, 30(1) | Consumers are motivated by earning immediate intermediate tokens ("mediums" such as points), not solely by the distant final reward. | Awarding visible points immediately upon order settlement (displayed right on `/checkout/return`) reinforces the habit loop on purchase #1. |
| **Magnitudes, Reward Distances & Step-Size Ambiguity** — Bagchi & Li (2011), *Journal of Consumer Research* (`doi:10.1086/656392`) | Comparing `1,000 pts (10 pts/$1)` vs. `100 pts (1 pt/$1)` for the same `$6` reward: when **step size is ambiguous**, higher magnitudes make early distance feel daunting (`200/1,000`) and exaggerate late closeness (`800/1,000`). When **step size is crystal-clear and transparent**, consumers integrate earn rate cleanly without confusion. | Avoid opaque dollar-multiplier math (`13.4 pts/$1`). Use an **unambiguous per-item step size (`100 Hive Points per full-size bar; 500 points = 1 free bar`)** paired with a **5-cell visual Honeycomb Stamp Card** so distance is instantaneously legible at a glance! |

#### Recommendation: Hybrid "Hive Points" (`100 pts / bar`, `500 pts = Free Bar`) + 5-Cell Honeycomb Visual

| Criterion | Model 1 (`5 bars = 1 pt`) | Model 2 (`1 bar = 1 stamp, 5 = free`) | **Recommended: Hybrid (`100 Hive Pts/bar, 500 = Free` + 5 Honeycomb Cells)** |
|---|---|---|---|
| Immediate reward after Bar #1 | None (`0 pts` — high churn risk) | Yes (`1/5`) | **Yes (`+100 pts` + Cell 1 fills gold)** |
| Step-size clarity (Bagchi & Li 2011) | Confusing | Maximum clarity | **Maximum clarity (`100 = 1 cell`)** |
| Supports Endowed Progress without giving away a full 20% bar | No | Hard (minimum increment = 20% of reward) | **Yes (`+50 pts` for feedback questionnaire = half-cell head start!)** |
| Scales to Wolf Molds (1 oz), Bundles, Honey & Candles | No | Awkward fractional stamps | **Yes (`50 pts` mini/1 oz, `100 pts` 4 oz bar, `300 pts` 3-bar bundle)** |
| Integer-exact DB ledger | Yes | Yes | **Yes (`points_delta integer`)** |

*Alternative if owners prefer pure stamp simplicity:* `1 bar = 1 stamp` on a 6-cell card starting with 1 welcome stamp pre-filled (5 paid bars to complete, capturing the Nunes & Drèze endowed progress lift with zero point arithmetic). The database schema (`points_delta integer` + configurable `points_per_free_bar` policy) supports **either** scale purely by configuration!

### 3.2 Double-Sided Referral Program Research

- **Referred Customer Value (Schmitt, Skiera & Van den Bulte, 2011, *Journal of Marketing*; 2018 follow-up, *Journal of Marketing Research*)**: Tracking ~10,000 customers over nearly three years, peer-reviewed evidence established that referred customers were worth **at least 16% more** in average lifetime value than demographically matched non-referred customers, driven by stronger product-fit matching and social ties—with lower churn persisting while the referrer remained active.
- **Two-Sided Framing & Post-Purchase Release**: Giving the friend a concrete benefit (*25% off their first bar*) reframes sharing from a self-serving pitch into doing a friend a favor, lifting share rates. Releasing the referrer's **Free Bar Voucher** strictly *after* the friend's paid order settles (never on click or share) minimizes liability and motivates active personal follow-up.
- **AOV Protection Lever**: Conditioning the referrer's free-bar release on a configurable minimum qualifying basket (`min_qualifying_order_minor`, e.g., `$0` any bar vs. `$15` / 2+ bars) directly protects Order-1 unit economics while encouraging advocates to recommend multi-bar bundles.

### 3.3 Legal & Disclosure Compliance (FTC 16 CFR Part 255 & FDA/CPSC Boundaries)

- **FTC Endorsement Guides (`16 CFR Part 255`, 2023 revision)**:
  - `§ 255.1(a)` & `§ 255.5(a)`: Receiving a **free product sample**, **discount**, or **free referral bar** is a *material connection* that must be clearly and conspicuously disclosed whenever an endorsement, review, or referral recommendation is shared publicly—even if no positive review was required in exchange for the free bar.
  - **Architectural enforcement**:
    1. Every `sample_feedback` record stores `received_free_sample boolean NOT NULL` and explicit `public_quote_consent boolean NOT NULL DEFAULT false`. No quote may ever be displayed on `/goods` without consent AND an automatic `"Gifted evaluation bar"` disclosure badge.
    2. Referral share templates and `/r/[code]` landing banners state the mutual reward transparently in plain language (*"25% off your first bar — and your friend earns a free bar when you order"*).
    3. Feedback forms ask strictly for honest performance observations (never gate rewards on positive scores!).
- **FDA Soap vs. Cosmetic Claims (`docs/11-business-readiness-evidence.md`)**: Questionnaire prompts and public copy focus strictly on cleansing performance, longevity, lather, scent, and comfort—never medical or therapeutic skin-treatment claims.

---

## 4. Unit Economics & Margin Analysis

Based on founder-supplied working estimates (**$10–$12 retail price per 4 oz bar**; **~$4–$5 direct raw material COGS per bar**; illustrative US Stripe card processing at **2.9% + $0.30**—actual fees depend on the merchant's verified Stripe pricing schedule, and actual batch COGS can be computed from `supply_movements.unit_cost_minor` + `production_batch_consumptions`):

| Scenario | Gross Revenue | Est. Direct COGS (@ $4.50/bar) | Est. Stripe Card Fee | Est. Net Contribution | Strategic Takeaway |
|---|---:|---:|---:|---:|---|
| **1 Full-Price Bar ($12)** | $12.00 | $4.50 | ~$0.65 | **+$6.85** (~57%) | Healthy baseline local-pickup margin. |
| **1 Full-Price Bar ($10)** | $10.00 | $4.50 | ~$0.59 | **+$4.91** (~49%) | Still solid; fixed $0.30 fee hurts single-bar orders more. |
| **3-for-$25 Bundle ($8.33/bar)** | $25.00 | $13.50 | ~$1.03 | **+$10.47** (~42%) | **Best cash generator**: lifts AOV 2× and cuts Stripe fee from 5.9% to 4.1%! |
| **First Bar 25% Off ($12 -> $9)** | $9.00 | $4.50 | ~$0.56 | **+$3.94** (~44%) | Profitable even on Order #1! |
| **Double-Sided Referral (Friend buys 1 × $12 bar @ 25% off + Referrer gets 1 Free Bar)** | $9.00 | $9.00 (2 bars) | ~$0.56 | **−$0.56** (Order 1 CAC) | Ultra-low ~$0.56–$2.50 CAC; turns strongly positive on Friend's 2nd bar (+$6.85). |
| **Double-Sided Referral w/ 2-Bar Min or 3-for-$25** | $18.00–$25.00 | $13.50–$18.00 | ~$0.82–$1.03 | **+$3.68 to +$5.97** | **Profitable immediately on Order #1** while still gifting a free bar! |
| **Loyalty Cycle (5 Paid @ $12 + 1 Free Bar)** | $60.00 | $27.00 (6 bars) | ~$2.04–$3.24 | **+$29.76–$30.96** (~50%) | Effective 16.7% discount; retains >80% of gross profit across the 6-bar cycle. |
| **Tester Sampling (3 Gifted Bars -> 1 New Buyer)** | $12.00 (1 bar) to $25.00 (bundle) | $13.50 (3 samples) + $4.50–$13.50 | ~$0.65–$1.03 | −$6.65 on 1 bar; **break-even at ~2–3 paid bars** | Break-even requires ~2 paid bars per 3 samples (easily exceeded by repeat or referred buyers). |

### Non-Negotiable Margin Guardrails

1. **Single-discount stacking rule**: Only **one** promotional discount/bundle/referral code applies per Checkout Session (matching Stripe's native 1-discount-per-session limit). Free earned reward vouchers may optionally attach to a paid cart (configurable `allow_voucher_with_bundle` default `false`).
2. **Configurable minimum qualifying referral spend**: `referral_settings.min_qualifying_order_minor` (default owner-selectable: `0` for max virality vs. `1500` [$15] for Order-1 profitability).
3. **Monthly free-bar referral cap**: Configurable `max_referral_rewards_per_month` (default `10` per referrer) protects finite small-batch curing stock from viral spikes.

---

## 5. Catalog Hierarchy Architecture (`Soap Lines -> Scents -> Formats`)

### Why We Add `product_lines` Above `products` (Instead of Flattening Scents into `product_variants`)

Verified against `origin/main` (`81d83d3`):
- `product_recipes` (`migrations/010_supplies_recipes_batches.sql:19-29`) attaches **1:1 to `products.product_key`** — each scent has distinct fragrance/essential oil weights and potentially different botanical additives.
- `products.ingredients` (`migrations/004_product_ingredients.sql:15-17`) attaches **1:1 to `products`** — each scent has its own reviewed public ingredient list.
- `products.photo` (`migrations/003_product_photos.sql:1-32`) attaches **1:1 to `products`** — each scent bar has its own photograph.
- `product_variants` (`migrations/001_inventory.sql:15-24`, `010:41-43`) already cleanly represents physical formats/molds (`4 oz Bar`, `4 oz Wolf Mold`) with immutable `sku`, `price_minor`, `recipe_bar_equivalent`, Code 128 barcodes (`src/server/barcodes.ts`), and `(variant_key, location_key)` stock balances in `inventory_levels`.

Adding an optional parent **`product_lines`** grouping above `products` delivers the exact storefront hierarchy founders want **with zero disruption to recipes, barcodes, batch deductions, stand sales, or order lines**:

```text
product_lines (Base Formula / Brand Line)
  ├── line_key: "the-true-soap"       ("The True Soap" — Distilled Water + Beeswax Base)
  │     ├── product: "the-true-soap"            (scent_label: "Vanilla & Tonka Bean")  -> variants: [4 oz Bar, 4 oz Wolf Mold]
  │     ├── product: "the-true-peppermint-soap" (scent_label: "Peppermint")            -> variants: [4 oz Bar, 4 oz Wolf Mold]
  │     └── product: "the-true-cinnamon-soap"   (scent_label: "Cinnamon")              -> variants: [4 oz Bar]
  ├── line_key: "coconut-milk-soap"   ("Coconut Milk Soap" — Coconut Milk + Butters)
  │     └── product: "coconut-milk-delight"     (scent_label: "Warm Teawood")          -> variants: [4 oz Bar, 4 oz Wolf Mold]
  ├── line_key: "goat-milk-soap"      ("Goat Milk Soap")
  ├── line_key: "tallow-soap"         ("Tallow Soap")
  ├── line_key: "design-soaps"        ("Design Soaps")
  └── line_key: "raging-alcoholic"    ("Raging Alcoholic" — Craft Alcohol Soap Line)
```

### Removing Hardcoded Product-Key Coupling

Currently `src/content/soap-sensory.ts:1-28`, `src/content/soap-references.ts:10-42`, and `src/pages/index.astro:38-45` hardcode `"coconut-milk-delight"` and `"the-true-soap"`. Migration `013` adds nullable `products.merchandising jsonb` (`{ badge, hook, story, notes: string[], scores?: [number, number, number] }`) with strict domain validation so **every newly created scent automatically gets full Golden Apothecary presentation** from PostgreSQL, falling back gracefully to `soapSensoryProfile(key)` only for legacy rows until edited.

### Optional Base-Recipe Template Prefill

Each `product_lines` row may optionally store a `base_recipe_template jsonb` (supply keys + per-loaf weights for the base oils/liquids). When an owner creates a new scent under *The True Soap*, `/inventory/products/[key]#recipe` offers a one-click **"Prefill base formula from line (draft only)"** button so the maker only adds the scent/colorant oil—never overwriting saved recipes automatically!

---

## 6. Customer Identity Architecture (Zero New Paid Services)

Verified against `origin/main`:
- Firebase Auth (`src/server/auth/firebase.ts`) is **strictly administrator-only** (`google.com` + TOTP MFA + `admin_memberships`). We **do not** put customer accounts into Firebase Auth (preserving the isolated Spark project and avoiding Identity Platform billing surprises).
- Buyer pickup access (`src/server/pickup/access.ts`) uses an opaque 30-day same-browser cookie (`__Host-hive-buyer`) — sufficient for pickup booking, but too ephemeral for multi-month loyalty balances or cross-device referral rewards.

### Phased Passwordless Customer Identity Design

1. **Canonical Identity Key**: Normalized email address (`trim().toLowerCase()`) stored privately in `customer_accounts`:
   - `customer_id uuid PRIMARY KEY`
   - `email_normalized text NOT NULL UNIQUE` (accessible ONLY to `ADMIN_DATABASE_URL`; never exposed to `DATABASE_URL` or public APIs)
   - `email_hash char(64) NOT NULL UNIQUE` (`SHA-256("true-hive:customer-email:v1:" + email_normalized)`)
   - `alias_guard_hash char(64) NOT NULL` (strips Gmail dots / `+tag` sub-addressing solely for self-referral anti-fraud checks)
   - `display_first_name text` (optional, bounded 1–60 chars)
   - `referral_code text NOT NULL UNIQUE` (readable short code, e.g., `HIVE-7K4M`, generated CSPRNG without ambiguous `0/O/1/I` characters)
   - `is_ambassador boolean NOT NULL DEFAULT false`
2. **Automatic Frictionless Enrollment at Checkout**:
   - Stripe Hosted Checkout already collects `session.customer_details.email` on every paid order.
   - Inside `applyCheckoutPayment` (within the exact same PostgreSQL transaction as `held -> committed`!), the server upserts `customer_accounts`, binds `orders.customer_id`, awards `+100 Hive Points` per eligible paid bar into append-only `loyalty_ledger` (idempotent on `order_key`), and evaluates referral qualification!
   - Optional email input on `/inventory/sales` (Stand sales) lets in-person market/farm-stand buyers earn points on the exact same account!
3. **Customer Portal Access (`/rewards` & `/checkout/return`) — Zero Email Dependency in Phase 1**:
   - **Phase 1 (Immediate, $0 email cost)**: `/checkout/return` already verifies `__Host-hive-buyer`, so paid buyers immediately see their live **5-Cell Honeycomb Card**, **Hive Points balance**, **Free Bar Voucher codes**, and **Personal Referral Link + Copy/Share buttons**—and `/rewards` reads the same host-only buyer cookie (`__Host-hive-buyer`) for recent-order browsers! Admin lookup at `/inventory/growth` handles cross-device customer assistance.
   - **Phase 2 (Automatic upgrade once owner approves outbound email under `D15`)**: Enable optional **passwordless magic-link sign-in** (`POST /api/rewards/magic-link` -> single-use 15-minute SHA-256-hashed token -> sets host-only `HttpOnly; SameSite=Lax; Secure` `__Host-hive-customer` cookie, 30-day TTL, zero passwords to store or breach!).

---

## 7. Proposed PostgreSQL Schema (`013_soap_lines_growth_loyalty.sql`)

*Note: Migration `012_order_totals_tax_refunds.sql` is owned by the Live Payments Readiness epic (`docs/26-live-payments-readiness-and-roadmap.md`) so payments can ship independently before or alongside growth features!*

### 7.1 Table Summary & Immutability Contracts

| Table | Purpose | Mutability & Trigger Policy |
|---|---|---|
| `product_lines` | Soap base lines (*The True Soap*, *Coconut Milk*, *Goat Milk*, *Tallow*, *Design*, *Raging Alcoholic*) + optional `base_recipe_template jsonb` | Editable (`SELECT, INSERT, UPDATE, DELETE` for admin; `SELECT` for public read role on published rows) |
| `products` *(altered)* | Add `line_key text REFERENCES product_lines(line_key) ON DELETE RESTRICT`, `scent_label text`, `merchandising jsonb` | Preserves existing `products` privileges & optimistic `revision` |
| `inventory_movements` *(altered)* | Add `movement_type text NOT NULL DEFAULT 'adjustment'` (`'adjustment' \| 'order_pickup' \| 'stand_sale' \| 'batch_output' \| 'curing_discard' \| 'gifted_sample' \| 'referral_redemption' \| 'loyalty_redemption'`), optional `sample_id uuid`, `voucher_id uuid` | Existing **append-only / no-truncate trigger** (`ERRCODE '55000'`) preserved |
| `sample_distributions` | Audited gifted sample/tester bar records (`sample_id`, `sample_code` unique QR token, `variant_key`, `location_key`, `batch_id` nullable FK to `production_batches`, `quantity`, `unit_cogs_minor`, `recipient_alias`, `ambassador_customer_id`, `actor_key`, `created_at`) | **Append-only** trigger (`SELECT, INSERT` only) |
| `sample_feedback` | Questionnaire submissions (`feedback_id`, `sample_id` nullable FK, `product_key`, `variant_key`, `wash_method`, `days_lasted`, `washes_lasted`, `storage_method`, `comfort_score` 1–10, `lather_score` 1–10, `scent_score` 1–10, `overall_score` 1–10, `would_buy`, `notes`, `received_free_sample`, `public_quote_consent`, `submitter_customer_id`, `created_at`) | **Append-only** trigger (`SELECT, INSERT` only) |
| `customer_accounts` | Private email-indexed customer/ambassador identity (`customer_id`, `email_normalized`, `email_hash`, `alias_guard_hash`, `display_first_name`, `referral_code`, `is_ambassador`, `points_balance integer NOT NULL DEFAULT 0 CHECK (points_balance >= 0)`, `revision`, `created_at`, `updated_at`) | `SELECT, INSERT, UPDATE` (no `DELETE`) |
| `loyalty_ledger` | Authoritative append-only points history (`entry_id`, `customer_id`, `points_delta integer NOT NULL CHECK (points_delta <> 0)`, `balance_after integer NOT NULL CHECK (balance_after >= 0)`, `entry_type` [`'order_earn' \| 'stand_sale_earn' \| 'feedback_bonus' \| 'welcome_bonus' \| 'voucher_redeem' \| 'refund_clawback' \| 'admin_adjustment'`], `order_key`, `stand_sale_id`, `feedback_id`, `voucher_id`, `operation_id`, `reason`, `created_at`) + partial unique indexes preventing double-earn on same `order_key` or `feedback_id`! | **Append-only** trigger (`SELECT, INSERT` only) |
| `promotions` | Admin-configured promo rules (`promo_key`, `code` unique uppercase, `kind` [`'percent_off' \| 'fixed_off' \| 'bundle_fixed_price'`], `percent_bps`, `amount_minor`, `bundle_qty`, `bundle_price_minor`, `eligible_category`, `eligible_line_key`, `first_order_only`, `max_redemptions`, `redemption_count`, `starts_at`, `ends_at`, `active`, `revision`) | `SELECT, INSERT, UPDATE` (no `DELETE`, archive via `active = false`) |
| `reward_vouchers` | Single-use earned vouchers (`voucher_id`, `code` unique, `customer_id`, `source` [`'loyalty_500' \| 'referral_reward' \| 'feedback_promo' \| 'admin_comp'`], `kind` [`'free_bar' \| 'percent_off'`], `max_value_minor`, `percent_bps`, `state` [`'active' \| 'reserved' \| 'redeemed' \| 'voided' \| 'expired'`], `reserved_order_key`, `redeemed_order_key`, `source_referral_id`, `expires_at`, `created_at`, `updated_at`) | `SELECT, INSERT, UPDATE` (no `DELETE`) |
| `referral_attributions` | Referral lifecycle (`referral_id`, `referrer_customer_id`, `referred_customer_id`, `order_key` UNIQUE, `referral_code`, `state` [`'qualified' \| 'reward_issued' \| 'voided_refund' \| 'rejected_fraud'`], `reward_voucher_id`, `rejection_reason`, `created_at`, `updated_at`) | `SELECT, INSERT, UPDATE` (no `DELETE`) |
| `growth_settings` | Singleton (`id = 1 CHECK (id = 1)`) storing configurable policy knobs (`loyalty_enabled`, `points_per_bar` default `100`, `points_for_free_bar` default `500`, `feedback_bonus_points` default `50`, `referrals_enabled`, `referred_discount_bps` default `2500` [25%], `min_qualifying_referral_minor` default `0`, `max_referral_rewards_per_month` default `10`, `free_bar_max_value_minor` default `1200`, `revision`) | `SELECT, UPDATE` only |

### 7.2 Least-Privilege PostgreSQL Grant Matrix (Enforced by `checkAdminDatabaseAccess`)

Consistent with `migrations/001`–`011`, migration `013` runs `REVOKE ALL ... FROM PUBLIC` and never guesses role names; operators apply explicit grants:

| Table | Public Read Role (`DATABASE_URL`) | Private Runtime Role (`ADMIN_DATABASE_URL`) |
|---|---|---|
| `product_lines` | `SELECT` | `SELECT, INSERT, UPDATE, DELETE` |
| `growth_settings` | `SELECT` *(non-sensitive public rules only, or read via runtime)* -> **Prefer `Denied` on public role** to keep public read surface minimal; server reads policy via `ADMIN_DATABASE_URL` when commerce/growth is enabled! | `SELECT, UPDATE` |
| `sample_distributions`, `sample_feedback`, `loyalty_ledger` | **Denied** | `SELECT, INSERT` *(append-only)* |
| `customer_accounts`, `promotions`, `reward_vouchers`, `referral_attributions` | **Denied** | `SELECT, INSERT, UPDATE` *(no `DELETE`)* |

---

## 8. Security, Fraud Prevention & Privacy Controls

| Threat Vector | Server-Authoritative Control |
|---|---|
| **Self-referral farming (creating fake friend orders)** | Block referral reward if `buyer.email_hash === referrer.email_hash` OR `buyer.alias_guard_hash === referrer.alias_guard_hash` (catches `name+1@gmail.com` and dot-variants) OR same `orders.buyer_hash` cookie OR buyer already has a prior `paid`/`picked_up` order. |
| **Abandoned-cart reward farming** | Referrer's Free Bar Voucher is issued **only inside `applyCheckoutPayment`** after signed Stripe webhook confirms `payment_status === 'paid'`, never on share, click, or checkout creation. |
| **Order-then-refund abuse** | Signed `charge.refunded` webhook automatically voids any unredeemed `reward_voucher` sourced from that order and posts a compensating `refund_clawback` entry in `loyalty_ledger` (clamped at 0 balance with audit log if already redeemed). |
| **Voucher double-spend under concurrent checkouts** | `reserveCheckout` acquires `SELECT ... FOR UPDATE` on `reward_vouchers`, transitions `active -> reserved` tied to `reserved_order_key`, releases back to `active` on confirmed Stripe `expired` webhook, and transitions `reserved -> redeemed` atomically on `paid`. |
| **Feedback spam / questionnaire stuffing** | `/api/feedback` enforces strict request-size limits, fixed-window rate limiting (matching `createCheckoutAttemptLimiter`), optional `sample_code` single-submission uniqueness (`UNIQUE (sample_id)` where `sample_id IS NOT NULL`), and only grants `+50 Hive Points` once per unique verified `sample_code` or verified buyer order! |
| **Promo stacking margin erosion** | Deterministic server quote engine enforces at most **one** promotion/bundle/referral discount per order (`allow_promotion_codes: false` on Stripe Checkout; exact `amount_off` coupon created/bound server-side and verified in `validSession`). |
| **Customer PII leakage in public repo / APIs** | Public endpoints never return `email_normalized`, `customer_id`, or `sample_feedback.notes`. Admin UI masks customer emails where unnecessary and obeys `Cache-Control: no-store` + `X-Robots-Tag: noindex, nofollow`. |

---

## 9. Open Owner Decisions (Before Migration 013 Activation)

| ID | Decision | Options | Recommendation | Impact |
|---|---|---|---|---|
| **G-DEC-01** | Loyalty currency scale | **A**: `100 Hive Pts/bar -> 500 pts = Free Bar` (+ 5-cell Honeycomb visual + `+50 pts` feedback head start) vs. **B**: Pure `1 stamp/bar` on a 6-cell card starting with 1 welcome stamp | **Option A** (captures Endowed Progress, Goal-Gradient, clear step size, and multi-format scaling) | Stored as configurable values in `growth_settings` — easy to tune later. |
| **G-DEC-02** | Minimum friend spend to trigger Referrer's Free Bar | **A**: Any paid bar (`$0` min — max virality, ~$0.56–$2.50 net Order-1 CAC) vs. **B**: `$15+` / 2+ bars (immediately profitable on Order #1) | **Start with Option A** for initial 50 ambassador referrals, then review cohort LTV in `/inventory/growth` and toggle `min_qualifying_referral_minor` if needed. | Zero code change — live `growth_settings` toggle! |
| **G-DEC-03** | Standalone `$0` Free Bar fulfillment path | **A**: Direct PostgreSQL atomic redemption order (`total_minor = 0`, skips Stripe, goes straight to local pickup scheduling) vs. **B**: Stripe No-Cost Checkout Session (`100%`-off coupon) | **Option A** for local pickup simplicity & zero Stripe overhead; confirm Tennessee sales-tax rules on 100% promotional comps with tax advisor (`docs/11`). | Affects `orders.total_minor >= 0` constraint in migration `012`/`013`. |
| **G-DEC-04** | Initial Soap Lines to seed in production | Confirmed lines from strategy session: *The True Soap*, *Coconut Milk Soap*, *Goat Milk Soap*, *Tallow Soap*, *Design Soaps*, *Raging Alcoholic* | Create lines via Private Studio (`/inventory/products/lines`) — never auto-seed fake published inventory! Draft lines stay hidden until at least one active scent is published. | Preserves `AP-04` no-fake-inventory invariant. |
| **G-DEC-05** | Outbound customer email (magic links & reward alerts) | **A**: Defer email (`D15` — use same-browser `/checkout/return` + `/rewards` + operator lookup first) vs. **B**: Approve low-cost transactional email provider (e.g., Resend free tier / Porkbun SMTP) | **Option A for V1 launch** (zero new vendor/cost), with schema & token hooks ready for Option B in V1.1! | Keeps V1 strictly $0/mo incremental infrastructure. |

---

## 10. Phased Implementation Roadmap (GitHub Epic [#84](https://github.com/Cody-Sims/the-true-hive/issues/84))

- **Wave 1 (Parallel — Foundation & Prototypes)**:
  - `#86` (`G1`, `M`): Interactive Private Studio UI prototypes (`prototypes/growth-engine/`) for Soap Lines, QR Feedback, 5-Cell Honeycomb Card, Referral Share/Landing & Business Card Sheets
  - `#88` (`G2`, `M`): Migration `013_soap_lines_growth_loyalty.sql` + append-only triggers + `checkAdminDatabaseAccess` least-privilege guards
- **Wave 2 (Parallel after `#88` — Catalog, Sampling & Print Collateral)**:
  - `#90` (`G3`, `M`): Soap Line -> Scent -> Format catalog hierarchy on Golden Apothecary storefront & Private Studio editor + DB-backed merchandising
  - `#91` (`G4`, `M`): Audited sample/tester bar distribution ledger, mobile QR `/feedback` questionnaire & batch longevity insights
  - `#96` (`G5`, `S`): Printable 3.5"×2" business card & soap-insert SVG QR sheet generator in Private Studio *(blocked by `#91`)*
- **Wave 3 (Parallel after `#88` & Payments `#92` — Promotions, Referrals & Loyalty)**:
  - `#93` (`G6`, `M`): Server-authoritative promotions & bundle pricing engine (`FIRST25`, `3 for $25`, single-use vouchers) integrated with Stripe Checkout
  - `#94` (`G7`, `M`): Double-sided Referral & Ambassador program (`/r/[code]`, attribution, anti-fraud & post-payment Free Bar issuance)
  - `#97` (`G8`, `M`): Hive Points loyalty ledger (`100 pts/bar`, `500 pts = free bar`, endowed progress) & customer Honeycomb `/rewards` portal *(blocked by `#88`, `#91`, `#92`, `#93`, `#95`)*
- **Wave 4 (Integration Gate after `#86`–`#97`)**:
  - `#99` (`G9`, `S`): Zero-tracker Growth, Retention & Longevity analytics dashboard + full Playwright/axe E2E proof (`390px` & `1440px`) & PostgreSQL role grant runbooks
