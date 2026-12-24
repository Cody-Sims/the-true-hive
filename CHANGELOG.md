# Change log

## Unreleased

### Changed

- Browse inventory one product family at a time and receive stock for the exact variant.
- Fit Products filters and the selected variant's stock actions into a more compact inventory workspace.
- Support keyless product-photo uploads to a dedicated private UAT bucket.
- Clarify storefront search titles, add accurate site and product breadcrumb metadata, and keep disabled checkout recovery free of sandbox wording.
- Serve smaller responsive versions of the apiary photo on Home and About.
- Use The True Hive's bee logo and a shopping cart icon in the storefront header.
- Simplify public storefront and rewards copy, and separate privacy, refunds, and pickup guidance.
- Let verified UAT administrators use their existing sign-in without a tester code.
- Enable customer order lookup on production with shared database-backed limits and a coarse budget that does not trust unverified forwarding headers.
- Enable search discovery for public production pages through a canonical sitemap, while excluding staff and customer workflow URLs. Keep sandbox checkout and internal pickup instructions off the public homepage.
- Make soap feedback ask for the specific scent and format and explain how to count uses. Compare longevity, comfort, lather, scent strength, and overall satisfaction in Studio by bar and wash method, with response counts for context.
- Print general offer QR cards that carry `FIRST25` or a custom promo code into the shopper's cart for eligibility checks. Ambassador links now open in-stock soaps after recording the referral; tester cards still open the feedback form for their bar.

### Security

- Require a short-lived tester session for UAT storefront and catalog access, independently of inventory sign-in.
- Require the existing Google/TOTP administrator session and current membership for inventory, sprint, every design/planning workspace and direct dependencies on the canonical apex. Preserve public cart/contact/storefront behavior and share verified administrator navigation.
- Replace public Pages content with canonical redirects only. Preserve current gallery/editor/pickup workspaces and binary images in the private server bundle. The exact old production inventory-origin environment value migrates safely to apex-only authorization; no cookie-domain widening.

### Added

- **Order pickup on the order page and customer order lookup**: Schedule pickups from `/inventory/orders/[id]` with one shared slot picker (7-day strip, morning/afternoon/evening times, single confirm); the Pickups desk links there instead of expanding an inline scheduler. Pickup times show in the viewer's own time zone with no GMT/UTC/offset text. Customers can find an order at `/orders` with the order number plus checkout email (rate limited, identical not-found responses, one-hour order-scoped grant, private arrival directions withheld) or by signing in as a member. The lookup is opt-in (`ORDER_LOOKUP_ENABLED=true`, off otherwise with a plain "temporarily unavailable" page) and hardened for production: migration 017 adds an email-hash index and a shared database rate limiter (digests only, degrading to per-process limits with one warning if the table or its grant is missing), a configurable trusted proxy hop count (`PICKUP_TRUSTED_PROXY_HOPS`) for the address budget, and a per-client member read budget. Phones also get a compact public header (Menu rightmost, Call and the dark mode switch in the menu), slimmer top strips, section tabs pinned to the top of inventory pages, and fixes for squeezed and overlapping inventory inputs.
- **Inventory UI cleanup (Orders, History and every private inventory page)**: Add shared design tokens and primitives (status badges, notices, buttons, fields, filter bar, data table, ledger rows, confirm dialog, pagination, workspace tabs and breadcrumbs), a consistent 44px/16px control spec and a single focus ring. Rebuild Orders (attention-first filters, counts, status events, related records, safe return links), History and Supplies history (type/date/search filters, labelled actors, order links via the new nullable `inventory_movements.order_key`, migration `014` with backfill) and the Pickups, Store, Locations, Supplies, Batches, Sales, Samples, Growth and QR card pages. Bundled client scripts are no longer inlined (`assetsInlineLimit: 0`) so the nonce-based CSP never blocks them. Dispute due-date display is not included yet.
- **Live Stripe Payments Readiness (Epic #83 — `#87`, `#85`, `#92`, `#89`, `#95`)**: Add fail-closed `CHECKOUT_MODE=stripe-live` isolation (`rk_live_`/`cs_live_`/`livemode=true` and synthetic-location guard), mode-aware storefront/admin checkout copy and `/privacy#order-policies`, forward migration `012` itemized order totals (`subtotal_minor`, `discount_minor`, `tax_minor`, `refunded_minor`, exclusive & inclusive Stripe Automatic Tax support behind `STRIPE_TAX_ENABLED=false`), idempotent `charge.refunded` and `charge.dispute.created`/`updated`/`closed` webhooks with audited post-refund commitment release/write-off (honoring `D25`), and leader-safe periodic reconciliation + admin refresh + navbar quarantine/dispute alert badge. Live activation remains gated by `#98`.
- **Growth Engine: Sampling, Printable QR Cards, Promotions, Referrals & Loyalty (Epic #84 — `#88`, `#90`, `#91`, `#96`, `#93`, `#94`, `#97`, `#99`)**: Add interactive Private Studio prototype suite (`prototypes/growth-engine/`), forward migration `013` with append-only ledgers and `checkAdminDatabaseAccess` guards, audited `gifted_sample` distribution and mobile QR `/feedback` questionnaire with FTC 16 CFR Part 255 flags, zero-network ISO/IEC 18004 SVG QR 10-up 3.5"×2" printable business card sheets (`/inventory/growth/cards`), server-authoritative promotions/bundles (`FIRST25`, `3-for-$25`, single-use Stripe coupons, atomic `$0` Free Bar pickup orders), double-sided `/r/[code]` Referral & Ambassador program with anti-fraud and refund clawback, Hive Points (`100 pts/bar -> 500 = Free Bar`, 5-cell Honeycomb `/rewards` portal & Stand Sales earn), and zero-tracker PostgreSQL cohort analytics (`/inventory/growth`) within the preserved 8-link `InventoryNavbar`. (Note: Soap Lines `#86` was retired per owner decision in favor of keeping scents/formats as standard products & variants and preserving the existing storefront UI.)
- **Storefront UI Polish**: Replace the verbose `"Appearance: Auto/Light/Dark"` header button with a compact icon-only dark/light toggle defaulting to OS `prefers-color-scheme`, make the product shelf dynamically responsive (`auto-fit`) with compact cards so a full row fits cleanly on screen, and fix the home hero's full-bleed radial glow and collage tile framing.
- Create and fully edit shared sprint tasks, use quick status/discard controls, restore archived work, and filter by priority or archive view. Preserve task notes and reject conflicting edits; apply additive migration 009 before deployment.
- Private, shared team sprint board with drag-and-drop status changes, touch and keyboard controls, two assignees, search, and filters. The separate prototype remains read-only.
- Native post-checkout pickup selection and private inventory scheduling, with explicit site policies, dated hours, atomic capacity, retained appointments/impact review, paid-unscheduled/help queues and operator assistance; start disabled with no seeded sites or hours.
- Distinct audited archive/restore-to-draft and guarded permanent product/variant deletion; preserve stock, order, movement, photo and identity history.
- A direct-link, mobile-friendly team sprint board on the main website, with read-only task details and no private backlog data.
- Connected fictional post-checkout pickup and operator-hours prototypes, with per-location windows, date exceptions, confirmation/rescheduling, conflict recovery and affected-booking review; add an explicitly draft implementation plan without enabling real scheduling.

- Improve Workbench with shared page scrolling that moves form and customer preview together, a mobile preview modal, section shortcuts and device-local draft autosave/restore, with clear/reset and storage/cross-tab warnings; photos and real inventory are never persisted.
- Two guided-editor scrolling prototypes: a shared page that moves form and product together, and a compact non-scrolling card beside a form-only scroll area; retain full-page modal preview and previous comparisons.
- Refined direction 02 with anchored mobile step navigation, retained editing context, a mobile preview modal and clickable collection-card-to-product-page preview; preserve the original comparisons and live editor.
- Three interactive Add / Edit product redesign studies with explicit variant archive/restore/delete actions; prioritize the current review and consolidate older concepts into a linked archive without changing the live editor.
- Five fresh product-page-only studies with compact purchase, ingredient-map, format-comparison, paper-label and gallery-focused layouts; leave live home, store and product pages unchanged.
- Five separately published storefront prototypes with distinct home/store/product layouts, accessible ingredient panels, individual variant imagery and local-only demo carts; preserve the original ten-design studio and the live design.
- Four separate single-variant soap styling references and a synchronized image/format gallery; retain owner-photo priority and explicit AI-reference disclosure.
- Original, responsive AI soap-styling references for the two current products, clearly disclosed and automatically superseded by uploaded owner photography.
- Private inventory-home balances and inline audited Add/Reduce controls, with received-unit presets that require explicit review and submission.
- Faithful ingredient import from explicit Details blocks and generated ingredient text, preserving size notes and existing identities.
- Internal Code 128 SKU labels, protected image rendering and explicit printing, plus blank-only suggestions for new variant identifiers; no retail registration or fees.
- Audited inventory-admin purchase switch, closed by default, that preserves catalog/cart access and existing order processing without bypassing test-only payment configuration.
- Owner-confirmed Madisonville pickup address with arrangement-only visiting guidance and explicit notice that tax calculation is not enabled.
- Ordered ingredient editing and escaped product ingredients, with an additive migration that preserves existing products and legacy edits.
- Inventory-priced persistent shopping cart with bounded variant quantities, current-price review and an explicitly gated Stripe test-checkout handoff.
- Location-scoped customer stock notices showing exact counts only at 1-5 available and sold-out at zero, without exposing normal inventory counts.
- Free contact/service inquiry drafts with safe email-link encoding, accessible validation and a no-JavaScript email fallback; visitors send messages themselves.
- Live storefront-card previews and example field placeholders while creating or editing products, including private saved photos, without saving sample data or publishing draft changes.
- Private, bounded product-photo upload/replace/remove workflow with metadata-stripped WebP, audited retry-safe references and publication-gated first-party image delivery; configuration and rollout gates remain explicit.
- Owner-approved website refresh with URL-based collection search/filter/reset, practical accessibility guidance and original brand-sharing artwork.
- Secure inventory-phase specification and operator runbook, with isolated Firebase/app-enforced MFA, Stripe card-only test checkout and separate held/paid/physical stock approved for implementation.
- Private owner-only admin-access provisioning with transactional membership/session revocation and no runtime-credential fallback.
- Forward-compatible held stock and revision constraints; count corrections preserve checkout allocations and return retry-safe audit receipts.
- Disabled-by-default private product/location/count/history/order workspace and APIs, with shared PostgreSQL shop data.
- Card-only Stripe test checkout, signed/idempotent payment and expiry processing, same-intent recovery and atomic physical pickup accounting; no live charges.

### Changed

- Unify the private Inventory controls on phones and tablets: one scrollable `segmented-nav` tab tray (Orders, Store, History, Supplies/Maker and product-editor step tabs) and one `inventory-chips` filter style, a two-column page-action grid, 44px touch targets, a 12px type floor, a collapsible Supplies readiness checklist, a sticky product-editor step bar with scroll tracking, and a compact action dock. Routes, access checks and stock behavior are unchanged.
- Keep Golden sensory tracks visible in wrapped cards at 320px with enlarged text, and preserve high-contrast Contact field outlines and invalid-state borders.
- Restore the explicitly selected Golden scent-and-lather meters and scent chips instead of catalog-count summaries on Home, Store and both soap details. Keep the exact recipe scores (95/78/84 and 82/94/92) and visible illustrative/not-lab-tested disclosure. Match the prototype's service panels, badges, rescue border, compact +24% evidence block, full call/helper actions, hero proportions and compact footer.
- Match the store's seasonal radar to the prototype's compact, dashed listings instead of image-heavy product cards; keep real prices, stock notices and product-detail links, align desktop collection pills beside the introduction, expose keyboard focus on the visible format labels, and keep format presentation synchronized during a pending add without changing its captured selection.
- Bring the Golden public pages into prototype layout and interaction parity: sun/moon appearance icons, five-link navigation and grouped footer, phone-left/email-draft-right Contact, real format-aware quick add, collection pills and seasonal radar, coordinated soap thumbnails/prices and ingredient cards, product-first Home with pickup steps, compact About, safe bee helper, and two-column Cart. Preserve authoritative catalog/checkout and no-JavaScript navigation; do not promote demo pickup bookings.
- Keep Golden public fragment destinations clear of the measured sticky header, with a non-sticky no-JavaScript fallback. Make dark-mode form feedback and signed-in workspace hover states readable, and use generic product links when no priced format can be selected.
- Implement the selected Golden Apothecary design on the public site with OS-aware and persistent Light/Dark appearance, a compact mobile hamburger and always-visible cart. Lead home/shop with genuinely stocked products, keep bee services below shopping, and add native FAQs. Preserve existing catalog, owner-photo, variant, pickup, checkout, indexing and private-admin boundaries; retain all prototypes separately.
- Compact the selected Golden Apothecary mobile preview with a sticky wordmark/cart header, accessible hamburger navigation, 44px touch controls, and collapsible preview tools. Keep appearance and call actions inside the mobile menu, wrap enlarged text without overlapping controls, restore focus on dismissal and concept changes, and preserve desktop navigation and other comparison designs.
- Refine the selected Golden Apothecary review with stocked-soap-first imagery, per-recipe sensory profiles, a separate lower bee-rescue and farm-pollination section, and complete bottom FAQs. Preserve adaptive light/dark mode and the public storefront; label sensory scores as illustrative preview guides. Product tile links retain the pictured format and price through navigation, reload, and the preview cart.
- Open active sprint tasks directly in the focused editor, with checklist progress and imported notes in an expandable section. Separate signed-in workspace links from the public header with responsive Inventory and Team board shortcuts.
- Redesign the shared team sprint board with self-contained task cards, custom dropdown controls, Sprint Pulse operational metrics, Board and List triage views with grouping/sorting, capped/collapsible Backlog and mobile stage tabs, interactive subtasks, target dates, blocker/size badges, per-column task creation and drag rank reordering without requiring a schema migration.
- Distinguish main inventory storage and Stripe Sandbox test inventory from customer meetup points; replace the old pickup address with Weigel's, Dunkin' and Pizza Hut and confirmed-time/2018 Nissan Altima instructions. Preserve stock and order history; meetup drafts have no available pickup times.
- Stop showing a waiting cursor on confirmed, locked product actions; reserve it for pending requests. Keep new-variant identifier suggestions readable above their guidance instead of collapsing into the field-help grid.
- Keep new MFA-verified administrator logins signed in for up to seven days instead of eight hours, and reuse active sessions when revisiting sign-in. Logout, revocation and one-hour CSRF protections remain unchanged.
- Unify stock-location records and linked pickup details/hours under Locations, focus Pickups on appointments, redesign the remaining inventory tabs with consistent cards and controls, and replace the mobile tab strip with an accessible hamburger.
- Integrate the native shared-page Workbench, current-data mobile preview and bounded account/product-scoped editable drafts; give the remaining inventory pages a cohesive shell while preserving explicit save/publication/physical-handoff controls.
- Replace Guided in the existing three-direction editor comparison with the improved scrolling/modal prototype while preserving gallery URLs, Add/Edit modes and unsaved-draft protection.
- Share public catalog-notice presentation and retire the legacy inline stock-control branch/client while preserving current storefront states, receiving, corrections and retry protections.
- Give the storefront an image-led product display with concise cards, visible per-format prices, direct format links and native product-page variant choices while preserving actual stock and checkout authority.
- Simplify the global header to Store, Services and About us; keep cart/pickup navigation within the store and trim the footer to contact and policy links without repeated shopper contact prompts.
- Consolidate repeated public page introductions and action links into reusable components, and document the component catalog and evidence-led cleanup plan.
- Use shared inventory navigation, page-heading and select components across Products, editors, locations, orders, history and store settings, with consistent mobile navigation, account disclosure and native dropdown styling.
- Group Products into compact category shelves with visible stock status, location-specific availability filters and a focused desktop/mobile stock-update inspector; preserve product creation, labels, location controls and audited adjustments.
- Replace repeated staging/coming-soon/paused-store prose with product-focused shopping pages, compact canonical starting prices, clearer buying controls and useful cart/checkout recovery links.
- Retain one contextual unavailable-checkout state and explicit test-store/no-real-payment/pickup labels when test mode is configured; document the owner's temporary current-deployment sandbox authorization and rollback boundaries.
- Move contact channels and email drafts to a dedicated Contact page; keep pickup details as a compact collection/cart notice instead of large homepage sections.
- Compact private product/location stock rows while keeping primary counts visible; disclose secondary counts and identifiers on demand and surface new-product/location actions.
- Make non-shopping pages customer-facing with the confirmed business phone, current About/privacy/accessibility information, hidden unconfigured channels and improved shared accessibility; keep shopping and deferred forms separate.
- Connect the public store to published inventory-managed products instead of the demo collection, preserving disabled checkout and indexing.
- Guide product creation with name-first fields, editable identifier suggestions and keyboard-accessible `(i)` help for keys, URLs, variants, stock codes and prices; preserve existing record identifiers.
- Enable the separately authorized MFA-gated inventory hostname for private catalog preparation, while public showcase mode and disabled checkout remain unchanged.
- Host the approved showcase at `https://thetruehive.com` with managed HTTPS and a path-preserving `www` redirect, retaining existing mail and preview DNS.
- Give the public homepage, collection, product, story and service pages one consistent Apiary Market visual identity without third-party fonts, tracking or invented business claims.
- Explain search URLs/history in the draft privacy guidance and accept restricted Stripe test keys without changing any payment-activation gate.

### Fixed

- Run forked native component browser gates before customer journeys so competing Chromium workers do not consume their unchanged 45-second subprocess budgets; retain partial diagnostics on failures.
- Keep the background product form still while the native mobile preview is open, restoring ordinary document scrolling when it closes.
- Declare the native studio and artifact-verifier parsers as production dependencies and verify a clean production-only native build in CI, instead of relying on development packages or incidental transitive copies.
- Retire the superseded inventory-list component and only its dedicated fixtures/tests; preserve current shelves, stock updates and published design history.
- Accept Stripe's current `/g/pay/` hosted Checkout URL for the exact verified test session, retaining the existing `/c/pay/` route and strict host, identity and query checks.
- Make product names and stock rows select their focused inventory panel, with keyboard selection, a clear active-row indicator and the prototype's image-led details and Receive action.
- Preserve existing photo-audit actions when upgrading store settings, restrict public low-stock counts to the configured pickup location, and restore the latest saved cart after checkout recovery without overwriting another tab's changes.
- Keep product drafts editable after an explicitly rejected duplicate key/slug/SKU instead of trapping creation in a revision-conflict workflow.
- Keep process-only liveness available on the inventory hostname so shared-service health probes can succeed without opening private inventory or database readiness routes.
- Skip navigation transfers keyboard focus to the main content, genuine missing pages offer recovery routes, and search/error pages no longer advertise normal-page canonical/share URLs.
- Idle inventory database disconnects no longer escape the pool and terminate the shared storefront service; diagnostics omit connection details.
- Bounded reconciliation rotates open and uncertain orders so later missed payment/expiry work is not permanently starved, without releasing unverified holds.
- Native admin/order suites retain isolated-database safeguards without requiring a machine-specific PostgreSQL port.
- Rate-limited checkout retries keep the same frozen intent instead of permitting a second unresolved hold.
- The exact inventory root and private HEAD requests receive the CSRF shell required by their layouts.

### Security

- Establish HttpOnly same-browser access before checkout reservation, bind only newly created orders, require session-bound CSRF for scheduling, and support expiry/revocation without public order claiming; apply forward migrations 007/008 and exact runtime grants before deployment.
- Local review now serves only the curated static artifact, preventing private environment, agent configuration and server files from being fetched through the preview.
- Inventory host/session/MFA/member/CSRF controls, locally revocable sessions and private runtime permission preflight; no personal-site admin-claim or owner-email fallback.
- Session creation serializes with membership revocation, and runtime permission checks reject protected column-only write grants.

## October 29, 2026

- Selected Apiary Market for the actual application, preserving all ten prototype URLs.
- Added the Astro/TypeScript native Node application, custom PostgreSQL schema and private audited inventory transactions, with no Shopify or Docker.
- Added native database, built-browser/accessibility and application-artifact CI gates, plus a CI-gated native Render configuration. Live payment, authenticated administration and mail remain deferred.
- Selected the native Render app and Neon Free PostgreSQL in Oregon, with private runtime/operator credentials and no paid database provisioning.
- Added database/schema preflight before server startup and routine liveness monitoring so free database compute can suspend; remote TLS remains certificate-verified with explicitly optional channel binding.
- Published the owner-approved preview through GitHub Pages and the gated main-branch workflow.
- Added only the `preview.thetruehive.com` CNAME; left the main domain, existing mail DNS and other zone records unchanged.
- Documented email as deferred, with phone/social contact planned and `contact@thetruehive.com` recorded as a future address, not an activated inbox.
- Added an explicit local SVG favicon to prevent project previews requesting a nonexistent host-root icon.

## Unreleased - October 28, 2026

### Added

- Seven additional original directions, bringing the review to ten coordinated homepage/store concepts.
- Shared collection, product/variant, demo cart, read-only checkout and inventory-lab views.
- In-browser project library rendering the real Markdown plans, requirements, sources, phases and design briefs.
- Local-to-growth business plan and a copyable/printable partner discussion workbook.
- Dedicated SEO/acquisition and inventory/fulfillment plans.
- Business-readiness evidence separating verified federal guidance from unverified Tennessee/local confirmation gates.
- Owner-approved public GitHub Pages review, an explicit publication allowlist, and gated CI/CD with preserved browser-dependency notices.

### Changed

- Product/local-sales priority and pickup-first fulfillment now drive the plan; shipping is a later gate.
- Future commerce targets an integrated primary-domain experience, not merely an unrelated external-shop link.
- Existing soap sales and owner-reported apiary/honey-allocation constraints shape the business roadmap; no retail honey/yield promise is invented.
- The original three concept URLs remain, with full shop/planning routes added.
- Interactive review uses a local HTTP server and a pinned local Markdown renderer; it does not depend on remote feeds, fonts or a CDN.

### Boundaries

- Samples are not real prices, stock, reservations, payments, orders or secured administration.
- The owner approved the current planning snapshot for public review; confidential future details are not authorized. The review is not production business/commerce hosting, and noindex is not authentication.
