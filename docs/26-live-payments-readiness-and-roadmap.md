# Audit & Roadmap: Completing Live Stripe Payments Configuration

Date: 2026-12-15  
Baseline Audited: `origin/main` (`81d83d3`, `stripe@23.1.0`, pinned Stripe API `2026-10-28.endive`)  
Status: **engineering workstreams P1–P5 implemented and verified locally (`#87`, `#85`, `#92`, `#89`, `#95`); live payments remain disabled until owner-gated P6 (`#98`) Stripe Dashboard, TN tax, and Sandbox rehearsal pass**

Related planning documents:
- [Secure Inventory Admin & Connected Checkout](15-inventory-admin-and-commerce.md)
- [Development, Deployment & Inventory Operations](14-development-and-operations.md)
- [Growth Engine Architecture & Data Model](24-growth-loyalty-referrals-architecture.md)
- Source-owned operational references: `` `docs/16-owner-setup-checklist.md` ``, `` `docs/18-stripe-payments-invoicing-tax-plan.md` ``, `` `REQUIRED_PERMISSIONS.md` ``

---

## 1. Audit Summary: What Is Already Built vs. What Remains

The True Hive already has an **unusually strong transactional foundation** for Stripe Hosted Checkout on `origin/main` (`81d83d3`): atomic stock holds (`held`), verified paid commitments (`committed`), physical departure at admin **Record pickup** (`on_hand`), idempotent Stripe creation (`idempotencyKey: order.id`), strict session/line-item verification, signed webhook settlement, quarantine (`reconciliation_required`), buyer pickup capability cookies (`__Host-hive-buyer`), and a store open/closed kill-switch (`storefront_settings.purchases_enabled`).

**However, the application is currently hard-locked to `stripe-test` mode and still requires 6 bounded engineering & operational workstreams before it can safely process real customer payments.**

| Workstream | Current `origin/main` Evidence | Readiness Status |
|---|---|---|
| **Transactional Holds, Webhooks & Pickup Stock** | `src/server/commerce/orders.ts:219-895`, `migrations/002_admin_commerce.sql`, `migrations/005_storefront_settings.sql` | **Complete (Test Mode)** |
| **1. `stripe-live` Runtime Mode & Mode Isolation** | `src/server/commerce/config.ts:8,23,56`; `src/server/commerce/stripe.ts:273,332,376,379,462,659,684,809`; `src/pages/api/checkout.ts:60`; `src/pages/api/webhooks/stripe.ts:26`; `scripts/reconcile-checkout.mjs:33` | **Missing (Hardcoded Test-Only)** |
| **2. Mode-Aware Customer & Admin Checkout UI** | `src/pages/cart.astro:73-93`; `src/pages/checkout/return.astro:9-10`; `src/pages/checkout/cancel.astro:9,14-15`; `src/pages/inventory/store.astro:38`; `src/pages/inventory/orders/index.astro:20,40,54,90` | **Missing (Hardcoded "TEST checkout")** |
| **3. Tax-Aware & Discount-Aware Order Totals (`012`)** | `src/server/commerce/stripe.ts:338-349,386-390,579-580` forces `amount_tax === 0`, `amount_discount === 0`, `automatic_tax: false`; `migrations/002_admin_commerce.sql:56` stores only single `total_minor > 0` | **Missing (Schema + Verifier Work)** |
| **4. Refunds, Disputes, Receipts & Post-Refund Stock Release** | `src/server/commerce/stripe.ts:655` ignores all events except `checkout.session.completed` & `checkout.session.expired`; no `refunded`/`disputed` order states or admin release action | **Missing (Webhook + Admin UX)** |
| **5. Automated Reconciliation, Quarantine Alerts & Refresh UI** | `scripts/reconcile-checkout.mjs` is manual CLI only (`docs/14:868`); no scheduled trigger, no admin "Reconcile now" button, no navbar quarantine alert | **Partial (Manual CLI Only)** |
| **6. Stripe Dashboard, Sandbox Rehearsal, Tax & Live Cutover** | `` `docs/18:96-99,201-204` `` & `` `docs/16` ``: no verified live `rk_test_`/`rk_live_` permissions, webhook delivery, 8-scenario rehearsal, TN tax registration, or backup SLA | **Blocked on Owner Setup & Rehearsal** |

---

## 2. Detailed Evidence-Backed Gap Analysis

### Gap P1 — Live-Mode Runtime Support & Fail-Closed Isolation (Code Blocker)

Verified test-only locks on `origin/main`:
- `src/server/commerce/config.ts:8,15,23` restricts `CheckoutConfig` strictly to `"disabled" | "stripe-test"`.
- `src/server/commerce/config.ts:56` regex `/^(?:sk|rk)_test_[a-zA-Z0-9]{8,240}$/` rejects all live keys (`rk_live_`, `sk_live_`).
- `src/server/commerce/stripe.ts:273` (`validSessionId`) rejects `cs_live_*`.
- `src/server/commerce/stripe.ts:332,376,379,462,659,684` hardcode `livemode === false` on sessions, products, prices, payment intents, and webhook events.
- `src/pages/api/checkout.ts:60`, `src/pages/api/checkout/access.ts:26`, `src/pages/api/webhooks/stripe.ts:26`, and `scripts/reconcile-checkout.mjs:33` all fail closed unless `config.mode === "stripe-test"`.

**Target Architecture:**
- Extend `CheckoutConfig` to `{ mode: "disabled" } | StripeCheckoutConfig` where `mode: "stripe-test" | "stripe-live"` and `expectedLivemode = mode === "stripe-live"`.
- Enforce **strict non-mixing invariants** at startup (`prepareCheckoutStartup`) and runtime:
  - `stripe-test` accepts **only** `(?:sk|rk)_test_`, `cs_test_`, and `livemode === false`.
  - `stripe-live` accepts **only** `(?:sk|rk)_live_`, `cs_live_`, and `livemode === true`, rejects any `CHECKOUT_LOCATION_KEY` matching synthetic test prefixes (`test-*`, `sandbox-*`), and requires `CATALOG_SOURCE=database` + `INVENTORY_ENABLED=true` + HTTPS canonical `SITE_URL`.
- Refactor `getCheckoutPresentation()` to return `{ enabled: boolean; mode: "disabled" | "stripe-test" | "stripe-live"; locationKey: string | null }` so UI layers branch cleanly without inspecting secrets.

### Gap P2 — Production Customer Copy, Policies & Admin Order Presentation

Verified test-only strings currently rendered to users on `origin/main`:
- `src/pages/cart.astro:73-93`: `"Stripe test checkout"`, `"Test mode — no real payment. Tax is not calculated in this test."`, `"Continue to TEST checkout"`, `"Retry the same TEST checkout"`.
- `src/pages/checkout/return.astro:9-10` & `src/pages/checkout/cancel.astro:9,14-15`: `"Back from test checkout"`, `"Stripe test checkout — no real payment"`.
- `src/components/TestCheckout.astro:37-42`: legacy direct product test-checkout block.
- `src/pages/inventory/store.astro:38` & `src/pages/inventory/orders/index.astro:20,40,54,90`: `"Test checkout only"`, `"Test orders"`, `"Test checkout ledger"`.
- `src/server/commerce/stripe.ts:49,112` & `src/pages/api/checkout.ts:64`: `"Test checkout is unavailable..."` API error responses.

**Target Architecture:**
- When `mode === "stripe-test"`: retain unmistakable high-contrast **TEST MODE — NO REAL PAYMENT** banners across cart, return, cancel, and admin orders.
- When `mode === "stripe-live"`: render production checkout copy (*"Secure Checkout via Stripe"*, *"Proceed to Checkout"*, *"Retry Checkout"*), truthful local-pickup + tax disclosures, and clear links on `/cart`, `/checkout/cancel`, and `/privacy` to owner-approved **Refund, Cancellation & Unclaimed Pickup No-Show Policies**.
- Remove or hide the redundant legacy `TestCheckout.astro` component in live mode so all customer purchases flow cleanly through `/cart` (supporting multi-item carts, bundles, discounts, and pickup confirmation).

### Gap P3 — Itemized Order Totals (Subtotal, Discount, Tax) & Stripe Automatic Tax (`migrations/012`)

Verified constraints on `origin/main`:
- `migrations/002_admin_commerce.sql:56,73` stores only `orders.total_minor > 0` and `order_lines.price_minor > 0`.
- `src/server/commerce/stripe.ts:338-349` asserts `amount_total === order.totalMinor`, `amount_subtotal === order.totalMinor`, `amount_discount === 0`, and `amount_tax === 0`.
- `src/server/commerce/stripe.ts:579-580` forces `allow_promotion_codes: false` and `automatic_tax: { enabled: false }`.

**Verified Stripe Automatic Tax Requirements (Official Stripe Docs, checked 2026-12-14):**
- Enabling `automatic_tax: { enabled: true }` requires: (1) Stripe Tax settings + active tax registration(s) in Stripe Dashboard (sandbox and live registrations are separate!), (2) product `tax_code` (from Stripe's canonical list—never guessed from a product name!) and `tax_behavior` (`exclusive` or `inclusive`), and (3) customer address resolution (`billing_address_collection: "auto" | "required"` or shipping address; for local pickup in Madisonville, TN, owner/tax advisor must verify Tennessee sales/use tax registration and origin-based local pickup rules per `docs/11-business-readiness-evidence.md:29`!).

**Target Schema (`migrations/012_order_totals_tax_refunds.sql`) & Verifier Rules:**
- Extend `orders` with:
  - `subtotal_minor integer NOT NULL` (backfilled from `total_minor` for existing rows; `> 0`)
  - `discount_minor integer NOT NULL DEFAULT 0 CHECK (discount_minor >= 0)`
  - `tax_minor integer NOT NULL DEFAULT 0 CHECK (tax_minor >= 0)`
  - `refunded_minor integer NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0)`
  - `payment_channel text NOT NULL DEFAULT 'stripe'` (`'stripe' | 'reward_voucher'`)
  - `customer_email_hash char(64)` (nullable; non-PII reconciliation & loyalty link)
  - `receipt_reference text` (nullable; Stripe charge/receipt ref)
  - `dispute_state text` (`NULL | 'needs_response' | 'under_review' | 'won' | 'lost'`)
  - Constraint: `total_minor = subtotal_minor - discount_minor + tax_minor` and `total_minor >= 0` (`>= 50` when `payment_channel = 'stripe'`, or `0` only when `payment_channel = 'reward_voucher'`).
- Extend `products` with optional `stripe_tax_code text` and `tax_behavior text CHECK (tax_behavior IN ('exclusive', 'inclusive'))`.
- Add explicit `STRIPE_TAX_ENABLED=false` default env flag.
- **Strict Component-Wise Verification in `validSession` / `validLines`**:
  - Verify `session.amount_subtotal === order.subtotalMinor`
  - Verify `session.total_details.amount_discount === order.discountMinor`
  - When `STRIPE_TAX_ENABLED=false`: verify `session.total_details.amount_tax === 0` and `session.amount_total === order.subtotalMinor - order.discountMinor`.
  - When `STRIPE_TAX_ENABLED=true`: verify `session.automatic_tax?.status === 'complete'`, `amount_tax >= 0`, and `session.amount_total === session.amount_subtotal - session.total_details.amount_discount + session.total_details.amount_tax`, persisting exact `tax_minor` and updated `total_minor` immutably upon `applyCheckoutPayment` (never weakening subtotal/discount equality!).

### Gap P4 — Refunds, Disputes, Receipts & Post-Refund Stock Lifecycle

Verified gaps on `origin/main`:
- `src/server/commerce/stripe.ts:654-667` ignores `charge.refunded`, `charge.dispute.created`, and `charge.dispute.closed`.
- `orders.state` (`migrations/002_admin_commerce.sql`) lacks `'partially_refunded'`, `'refunded'`, and `'cancelled'`.
- `D25` (`docs/05-decision-register.md`) establishes a vital accounting invariant: **refunds never automatically restock physical goods** (a returned or damaged bar cannot silently re-enter sellable stock!). However, if a buyer cancels *before pickup*, the operator currently has no audited UI button to release `committed` stock back to sellable!

**Target Architecture:**
1. Extend webhook handler to verify & settle signed `charge.refunded`, `charge.dispute.created`, and `charge.dispute.closed` events idempotently via `payment_events` (matched via immutable `orders.payment_intent_id` + `livemode` check).
2. Update `orders.refunded_minor`, transition `state` (`partially_refunded` / `refunded`), record `dispute_state`, and trigger loyalty/referral clawback hooks (`docs/24`).
3. Add an audited admin endpoint `POST /api/admin/orders/[id]/release` + UI action on `/inventory/orders/[id]` available **only** for `refunded`/`cancelled` orders that were **never picked up** (`picked_up_at IS NULL`):
   - Option A: **Release unpicked commitment to sellable** (`committed -= qty`, `on_hand` unchanged, audited in `admin_operations`).
   - Option B: **Write off damaged/returned stock** (`committed -= qty`, `on_hand -= qty`, append-only negative `inventory_movements` row with operator reason).
4. **Invoicing & Payment Methods Owner Gate (`docs/18` Phase S2)**:
   - Default live launch to **Stripe built-in Payment Receipts** (included at no extra fee; customer enters email in Stripe Checkout).
   - Keep `STRIPE_INVOICE_CREATION_ENABLED=false` until owner approves Stripe's post-checkout paid-invoice fee or standalone B2B/wholesale invoice workflow.
   - Confirm whether live launch stays `card`-only (with Apple Pay / Google Pay enabled via Stripe domain verification on `thetruehive.com`—no extra fee!) or enables Link/Cash App.

### Gap P5 — Automated Reconciliation Scheduling, Alerting & Single-Order Refresh

Verified gaps on `origin/main`:
- `scripts/reconcile-checkout.mjs` requires manual CLI execution. Missed webhooks leave `inventory_levels.held` locked indefinitely until manual intervention.
- Operators viewing `/inventory/orders` have no in-app way to trigger reconciliation or refresh a single `reconciliation_required` order from Stripe.

**Target Architecture (Zero Extra Monthly Cron Cost!):**
1. **In-Process Leader-Safe Periodic Reconciliation (`src/server/commerce/reconcile-scheduler.ts`)**:
   - Enabled via `CHECKOUT_RECONCILE_INTERVAL_SECONDS` (default `0` disabled in dev/test; recommended `300` [5 min] in production).
   - Acquires a non-blocking PostgreSQL session/transaction advisory lock (`pg_try_advisory_xact_lock`) so even multi-instance deploys never race.
   - **Neon Free-Tier Sleep Guard**: tracks whether any checkout was initiated since last sweep (or runs a lightweight check only on configured cadence) so idle overnight traffic does not waste Neon CU-hours unnecessarily.
   - Retains `npm run checkout:reconcile` CLI for manual incident response!
2. **Admin UI Controls**:
   - Add **"Reconcile pending checkouts"** button on `/inventory/orders` (`POST /api/admin/orders/reconcile` with CSRF + `operationId`) and **"Refresh from Stripe"** on individual quarantined `/inventory/orders/[id]` pages.
   - Show a compact warning count badge on the `Orders` tab in `InventoryNavbar.astro` whenever `count(state = 'reconciliation_required' OR dispute_state = 'needs_response') > 0`.

### Gap P6 — Operational, Dashboard & Legal Go-Live Checklist (`docs/18` S1 + S4)

These items **cannot be completed by code alone** and require owner participation in Stripe Dashboard, Render, Neon, and Tennessee revenue portals:

#### Phase A — Sandbox Rehearsal Gate (Before Live Cutover)
- [ ] **Stripe Sandbox Restricted Key (`rk_test_`)**: Provision minimum-permission key in *The True Hive sandbox* covering Checkout Sessions (Write), Line Items (Read), Coupons (Write—once promos land), and Payment Intents/Charges (Read)—explicitly denying Payouts, Transfers, Account Admin, and Refunds.
- [ ] **Sandbox Webhook Endpoint**: Register `https://thetruehive.com/api/webhooks/stripe` pinned to API version `2026-10-28.endive`, subscribed strictly to `checkout.session.completed`, `checkout.session.expired` (and `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed` once P4 merges). Capture signing secret (`whsec_...`) in Render.
- [ ] **Synthetic Test Stock Location (`AP-20`)**: Create dedicated location (e.g., `test-sandbox`) with synthetic stock so real Madisonville balances stay untouched; configure Render `CHECKOUT_MODE=stripe-test`, `CHECKOUT_LOCATION_KEY=test-sandbox`, `STOREFRONT_LOCATION_KEY=test-sandbox`, keep `SITE_INDEXABLE=false`.
- [ ] **8-Scenario End-to-End Sandbox Rehearsal**:
  1. Successful test card payment -> webhook settles `held -> committed`, receipt email delivered.
  2. Abandoned checkout -> `checkout.session.expired` releases `held`.
  3. Last-bar concurrent checkout contention -> second buyer receives clean conflict, zero oversell.
  4. Duplicate & out-of-order webhook replay -> `already_processed`, zero double-commit.
  5. Uncertain create / browser retry -> same `operationId` recovers session cleanly.
  6. Missed webhook recovery -> automated/CLI reconciliation settles or expires accurately.
  7. Atomic **Record pickup** -> `committed` & `on_hand` decrement once with append-only movement.
  8. Sandbox refund -> `charge.refunded` updates `refunded_minor`, does **not** auto-restock, admin manually releases unpicked commitment cleanly.

#### Phase B — Production Live Cutover Gate
- [ ] **Stripe Live Account Verification**: Complete business profile, bank payout verification, customer support phone, brand colors/logo, and card statement descriptor (`THE TRUE HIVE`).
- [ ] **Apple Pay / Google Pay Domain Registration**: Verify `https://thetruehive.com` in Stripe Dashboard if wallet express checkout is approved.
- [ ] **Tennessee Sales & Use Tax Confirmation (`AP-06`, `docs/11`)**: Confirm Tennessee seller registration, Monroe County / Madisonville local-pickup tax obligations, canonical Stripe `txcd_...` code for handcrafted soap, tax-exclusive vs. tax-inclusive pricing, and Stripe Tax fee approval. Configure **Live** Stripe Tax settings & registrations separately from Sandbox!
- [ ] **Invoicing Decision (`AP-06`)**: Confirm standard Stripe Payment Receipts (free) vs. Post-Checkout Paid Invoices vs. Standalone B2B Invoices.
- [ ] **Customer Legal Policies Published**: Owner approves Refund, Cancellation, Pickup No-Show & Privacy policy text on `/privacy` and `/cart`.
- [ ] **Neon Backup & Recovery SLA (`AP-08`)**: Rehearse restoring a non-empty database archive into an isolated recovery target; evaluate whether Neon Free's 6-hour history window meets acceptable data-loss tolerance for live paid orders (owner must explicitly approve any paid upgrade!).
- [ ] **Live Key & Live Webhook Cutover**: Provision `rk_live_...`, register Live webhook endpoint pinned to `2026-10-28.endive`, switch Render `CHECKOUT_LOCATION_KEY` & `STOREFRONT_LOCATION_KEY` back to real Madisonville location, remove synthetic test stock, set `CHECKOUT_MODE=stripe-live`, and enable `Store settings -> Purchases open`.
- [ ] **$1 Live Smoke Purchase & Full Refund Verification**: Execute one real card purchase, verify webhook settlement, receipt, tax calculation, pickup/refund handling, and reconcile Stripe payout ledger before announcing launch (`SITE_INDEXABLE=true`).

---

## 3. Payments Implementation Roadmap (GitHub Epic [#83](https://github.com/Cody-Sims/the-true-hive/issues/83))

- **Wave 1 (Parallel — Live Mode & UI)**:
  - `#87` (`P1`, `M`): Add `stripe-live` runtime mode with fail-closed test/live credential & event isolation
  - `#85` (`P2`, `S`): Make storefront cart, checkout return/cancel, and admin orders UI mode-aware + customer policies
- **Wave 2 (After `#87` — Schema, Tax, Refunds & Reconciliation)**:
  - `#92` (`P3`, `M`): Migration `012_order_totals_tax_refunds.sql` for itemized subtotal/discount/tax totals, product tax codes & gated Stripe Automatic Tax *(blocked by `#87`)*
  - `#89` (`P5`, `S`): Leader-safe automated checkout reconciliation, quarantine alert badge & single-order admin refresh *(parallel with `#92`; blocked by `#87`)*
  - `#95` (`P4`, `M`): Handle Stripe refunds, disputes, receipt metadata & audited post-refund admin stock release *(blocked by `#92`)*
- **Wave 3 (Operational & Release Gate)**:
  - `#98` (`P6`, `S`): Execute Stripe Sandbox 8-scenario rehearsal, live-account setup, TN tax confirmation & production go-live runbook *(blocked by `#87`, `#85`, `#92`, `#95`, `#89`)*
