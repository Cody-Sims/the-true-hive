# Production release checklist: develop to main

Status: **run once, 2026-12-19** (PR #101, main `69e813d`, Render; migrations 012 to 016 applied before the merge; no DNS change). Written after the UI plan work shipped to UAT; keep it for the next release. Use it
when promoting `develop` to `main` and production. It does not replace the runbooks; it
sequences them and records what this particular release changes:

- [Sharing and deployment](12-sharing-and-deployment.md): App Hosting rollout, cutover, DNS.
- [Development and operations](14-development-and-operations.md): migrations, role matrix,
  runtime variables, live-payments rollout.
- [True Hive UAT skill](../.github/skills/true-hive-uat/SKILL.md): what counts as hosted evidence.

Never store secret values, connection strings or Neon identifiers in this file or in a
terminal log you keep. Tick boxes in a copy or PR description, not in this template.

## 0. What this release contains

`main` is at `81d83d3` (two-tier inventory, #82). `develop` is about 120 commits ahead. The
release carries:

| Area                                         | Change                                                                              | Database or config impact                                                                                                                                                                    |
| -------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live-payments readiness                      | Fail-closed `CHECKOUT_MODE=stripe-live`, tax, refunds, disputes, reconcile          | Migration **012**; new env vars `STRIPE_TAX_ENABLED`, `CHECKOUT_RECONCILE_INTERVAL_SECONDS`                                                                                                  |
| Growth engine                                | Sampling, QR cards, promotions, referrals, loyalty, member accounts                 | Migration **013** (new tables) plus **manual grants** for the runtime role                                                                                                                   |
| Inventory UI redesign                        | Orders, History and every private inventory page; design tokens and kit             | Migration **014** (`inventory_movements.order_key`, owner-only backfill)                                                                                                                     |
| Dispute deadline                             | "Respond by" date from Stripe `evidence_details.due_by`                             | Migration **015** (nullable `orders.evidence_due_at`)                                                                                                                                        |
| Tax snapshot                                 | Order lines keep the tax behavior used at checkout                                  | Migration **016** (nullable `order_lines.tax_behavior`)                                                                                                                                      |
| Customer order lookup (next release; opt-in) | `/orders` and `/api/pickup/lookup` with shared rate limits                          | Migration **017** (`pickup_lookup_attempts`, `orders_customer_email_hash_idx`) plus a **manual grant**; new env vars `ORDER_LOOKUP_ENABLED` (off unless `true`), `PICKUP_TRUSTED_PROXY_HOPS` |
| Public site polish                           | Footer, cart, product, 404, rewards, feedback, accessibility copy, header Call link | None                                                                                                                                                                                         |
| App Hosting support                          | `apphosting.yaml`, `scripts/check-apphosting-env.mjs`, UAT rehearsal scripts        | Only matters when production moves to App Hosting                                                                                                                                            |

Migrations present on `develop` but not on `main`: `012` to `016` for the run recorded above; `017`
(order lookup hardening) was added afterwards and ships with the next release. Confirm with
`git diff --name-only origin/main origin/develop -- migrations`.

## 1. Gate: develop must be green and accepted on UAT

- [ ] **GitHub "Production CI" is green on the exact `develop` commit to release.** It was red
      from `e897cd2` until `ceba7ff` (2026-12-19): the Linux runner's wider fonts broke several
      320px and large-text layout tests that passed on a Mac. It is green at `ceba7ff`. Re-check
      with `gh run list --workflow "Production CI" --branch develop --limit 3` for the release SHA;
      a new layout test should be tried with a wider font (for example Verdana) before pushing.
      `main` protection requires `verify-and-build`, `site-checks` and `inventory-checks`, an
      up-to-date branch, and applies to administrators.
- [ ] Local gates on the release SHA (run from a clean checkout of that SHA):
      `npm run format:check`, `npm run check`, `npm run check:links`,
      `node scripts/check-inventory-drift.mjs --strict`, `npm test`,
      `INVENTORY_UI_BROWSER_TESTS=1 INQUIRY_BROWSER_TESTS=1 node --test tests/site/*.test.ts`,
      `npm run test:db` against a disposable local database (`true_hive_test`, created like CI: `CREATE ROLE true_hive_test WITH LOGIN CREATEROLE`, not superuser),
      `npm run build:site && npm run check:site-artifact`, `npx playwright test`,
      `npm run test:e2e:workflows`. Playwright uses fixed ports 4325 to 4327: nothing else
      may be running on them.
- [ ] UAT serves the release SHA (record build ID, rollout ID, archive checksum) and the
      hosted UAT checks in the UAT skill passed for the changed areas.
- [ ] A human signed in on UAT (Google + TOTP) and clicked through: Orders (list, detail,
      attention filter), History, Supplies, Products and the editor, Stand sales, Samples,
      Growth, Store (checkout switch, promotions jump), Locations, Pickups. Local fixtures and
      the login page are not evidence of this. Record any defects before promoting.
- [ ] If checkout, loyalty or disputes are in scope, the Stripe **test** journey passed on UAT
      (payment, expiry, refund, dispute event, signed webhook replay). If they are not in
      scope, production keeps `CHECKOUT_MODE` unchanged and this release does not enable live
      payments (see section 4).

## 2. Production inventory: what is true today

Fill these in before touching anything. Stop if any answer is unknown.

- [ ] Where production runs now: Render service (`the-true-hive-app`, auto-deploys `main` after
      checks pass) or already Firebase App Hosting (`the-true-hive` project).
      Sections 5 and 6 depend on the answer.
- [ ] Production database: which Neon project, branch and database; whether it is a different
      database from UAT. Confirm it is **not** the UAT database.
- [ ] Schema level: with the owner connection, `select max(name) from schema_migrations;`
      and list applied names. Expect `011_*` or later. If `012` to `015` are already applied
      (for example from an earlier live-payments rollout), skip them below; migrations are
      checksummed and never edited.
- [ ] Current `CHECKOUT_MODE`, `STRIPE_TAX_ENABLED`, `CHECKOUT_RECONCILE_INTERVAL_SECONDS`,
      `CATALOG_SOURCE`, `INVENTORY_ENABLED`, `SITE_URL`, `SITE_INDEXABLE` on the running
      production service (names and non-secret values only).
- [ ] Runtime role and owner role names (`DATABASE_URL`, `ADMIN_DATABASE_URL`,
      `MIGRATION_DATABASE_URL`). The web service must never run with owner credentials.

## 3. Database: backup, rehearse, migrate (before the new code serves)

The new application checks the schema at startup (`checkAdminDatabaseAccess` explains
`inventory_movements.order_key`, `growth_settings` and others). Deploying the code before the
migrations makes the inventory runtime fail to start. **Order is: migrate, then deploy.**

- [ ] Take a fresh Neon backup of production (a named branch such as
      `backup-pre-prod-012-016-YYYYMMDD`) and verify it exists and is ready.
- [ ] Rehearse on a disposable branch created from production data:
      `MIGRATION_DATABASE_URL=<owner url of the rehearsal branch> npm run db:migrate`, then
      verify: columns exist (`orders.subtotal_minor`, `tax_minor`, `refunded_minor`,
      `dispute_state`, `evidence_due_at`; `inventory_movements.order_key`), new 013 tables exist,
      `count(order_key)` matches the number of order-driven movements, and the
      `inventory_history_append_only` trigger is **enabled** afterwards. Delete the branch.
- [ ] Confirm the migration role is the table **owner** (014 disables and re-enables one trigger
      inside its transaction and cannot run as the runtime role). Pooled connections are
      rejected: use the direct owner connection.
- [ ] Choose a quiet window: 012 adds constraints on `orders` and 014 updates
      `inventory_movements`. Pause stand sales and pickups for a few minutes.
- [ ] Apply to production: `MIGRATION_DATABASE_URL=<owner url> npm run db:migrate` from the
      release SHA. Expect "Applied N migrations. Existing checksums verified."
- [ ] Run the **migration 013 grants** from
      [docs/14](14-development-and-operations.md#least-privilege-postgresql-grants-for-migration-013)
      as the owner for the production runtime role (`growth_settings`, `sample_distributions`,
      `sample_feedback`, `loyalty_ledger`, `customer_accounts`, `customer_sessions`,
      `promotions`, `reward_vouchers`, `referral_attributions`). Migrations never hardcode role
      names, so this is a manual step. 014 and 015 need no new grants.
- [ ] **Migration 017** (order lookup hardening, when releasing it; apply it in the release
      window, not earlier: `npm run db:migrate` run from `main` rejects a database that has an
      applied migration missing from source, and the grant below needs the table): verify as the owner that
      `orders_customer_email_hash_idx` and `pickup_lookup_attempts` exist (on a large `orders`
      table create the index first with `CREATE INDEX CONCURRENTLY`; the migration uses
      `IF NOT EXISTS`). Then run the **migration 017 grant** from
      [docs/14](14-development-and-operations.md#least-privilege-postgresql-grants-for-migration-017)
      as the owner: `GRANT SELECT, INSERT, UPDATE, DELETE ON public.pickup_lookup_attempts TO
    <admin_writer_role>;`. Order: migrate, grant, then deploy. A missing grant does not stop the
      app; the lookup limiter falls back to per-process limits and logs one warning
      (`shared rate limiter unavailable`), so check the logs after the first lookup.
- [ ] Verify with the runtime role (not the owner): the startup access check passes, and denials
      hold (no update/delete on `inventory_movements`, no schema creation). Do not grant or
      revoke operator access as part of this release.
- [ ] Record the migration names applied, timestamp, backup branch name and operator.

## 4. Configuration for the new code

- [ ] Add the new variables on the production service **only if missing** and keep safe defaults:
      `STRIPE_TAX_ENABLED=false`, `CHECKOUT_RECONCILE_INTERVAL_SECONDS=0` (App Hosting has no
      in-process timer; see section 6).
- [ ] Order lookup (opt-in, off by default): confirm on Render that `INVENTORY_ENABLED=true`,
      `ADMIN_DATABASE_URL` (the runtime role, never the owner) and a valid `ADMIN_CSRF_SECRET`
      are set, because the lookup, its grant cookie and the shared limiter all need them. Decide
      `ORDER_LOOKUP_ENABLED=true` explicitly (anything else leaves the lookup off and `/orders`
      explains), and set `PICKUP_TRUSTED_PROXY_HOPS` only after measuring Render's real
      `X-Forwarded-For` shape (`<client-written>, <visitor>, <edge>` means the visitor is second
      from the right, so `2`; the default `1` uses the right-most entry, which may be the shared
      edge address). UAT sets `ORDER_LOOKUP_ENABLED=true`; production stays off until this
      checklist is signed off.
      **Checked 2026-12-21 (read-only, names only):** the Render service `the-true-hive-app` has
      `INVENTORY_ENABLED`, `ADMIN_DATABASE_URL` and `ADMIN_CSRF_SECRET` set (and
      `/inventory/login` renders on the apex). It has neither `ORDER_LOOKUP_ENABLED` nor
      `PICKUP_TRUSTED_PROXY_HOPS`, which is the intended first-release state: the lookup stays
      off. Production sits behind Cloudflare (`server: cloudflare`, `cf-ray`), so expect the app
      to see `<client-written>, <visitor>, <cloudflare edge>`; that is a hypothesis, and the
      shape cannot be measured before code that reads the header runs on Render. Measure it
      before enabling the lookup (for example on a preview deploy of the release candidate with
      the lookup on, compare the entries of a request from a known address) and only then set
      `PICKUP_TRUSTED_PROXY_HOPS` (likely `2`). The address budget is a coarse 300 per 10
      minutes and the email, reference and global budgets are the real limits, so a wrong hop
      count cannot lock out customers on its own.
- [ ] Keep the existing `CHECKOUT_MODE`. Do not switch to `stripe-live` in this release unless a
      separate live-payments rollout is approved (docs/14 and docs/26-live-payments).
- [ ] `SITE_URL=https://thetruehive.com`, `CATALOG_SOURCE=database`, and (App Hosting only)
      `HIVE_HOSTING_ENV=production`. Keep `SITE_INDEXABLE=false` for the inventory release.
      See [the separate search launch](#public-search-launch) for enabling indexing. No UAT
      settings, Firebase project, database bindings or Stripe test keys may appear in production.
- [ ] Secrets only by Secret Manager/Render secret reference. Do not paste values anywhere.
- [ ] Stripe webhook endpoint (production): subscribed to `checkout.session.completed`,
      `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`,
      `charge.dispute.updated`, `charge.dispute.closed`, pinned to the API version in docs/26.
      The dispute deadline display needs `charge.dispute.created` and `.updated`. Skip if live
      checkout stays disabled; do it as part of the live-payments rollout instead.

## 5. Promote the code

- [ ] Open a PR `develop` to `main` (a plain merge, no squash that would hide history). Required
      checks must pass on the PR head; the branch must be up to date with `main`; do not bypass
      protection. If checks cannot run, stop and ask the owner to decide; do not weaken
      protection silently.
- [ ] Merge. **Render production:** the Blueprint follows `main` with `autoDeployTrigger:
    checksPass`, so the merge deploys after checks pass. Watch the deploy; do not trigger
      manual deploys of unchecked commits. **App Hosting production:** use the manual source
      release in docs/12 (clean `git archive` of the merged SHA, approved production config
      overlay with secret references, `firebase deploy --project the-true-hive --only
    apphosting:<backend> --config <cli-only config>`), with `npm run build:apphosting` and the
      production env as the pre-deploy build check.
- [ ] Only one release operator and one rollout at a time.

## 6. App Hosting specifics (skip while production is on Render)

- [ ] `HIVE_HOSTING_ENV=production`, `SITE_URL=https://thetruehive.com` at build **and** runtime;
      `APP_HOSTING_UPSTREAM_HOST` set to the exact Cloud Run host; Cloud Run invocation stays
      authenticated.
- [ ] Authenticated scheduled job running `npm run checkout:reconcile` before enabling automated
      checkout; never run reconcile schedules on Render and App Hosting at the same time.
- [ ] Follow the domain migration flow and preserve all unrelated Porkbun DNS records (mail/TXT).
      Keep Render available during propagation. DNS rollback restores the previous records.

## 7. Verify production after the rollout

- [ ] Health: `/api/health/live` is 200; `/api/catalog` reports `source: database` and the real
      products; robots/indexing match the release policy.
- [ ] Public pages 200 with no console or network errors and no horizontal overflow at phone and
      desktop widths: `/`, `/goods`, a product page, `/cart`, `/rewards`, `/about`, `/services`,
      `/contact`, `/feedback`, `/privacy`, `/accessibility`; `/does-not-exist` is a 404 with the
      search form and no CSP errors in the console.
- [ ] Order lookup, only if `ORDER_LOOKUP_ENABLED=true` was set: on the apex over HTTPS, look up a
      fresh order (order number plus checkout email): 200 with `Set-Cookie: __Host-hive-lookup`;
      a wrong email returns 404 after about 250 ms (identical body to an unknown order);
      `/orders` has `Cache-Control: private, no-store` and noindex; `www` redirects to the apex.
      If it stayed off, `/orders` shows the "temporarily unavailable" page and no "Find my order"
      link appears in the header, footer or checkout return page.
- [ ] Footer contains no product links that 404; Rewards shows no staff names or 2FA wording.
- [ ] `/inventory/login` is 200 with one `h1`; `/inventory/orders` redirects to login when signed out.
- [ ] A human operator signs in with Google + TOTP and checks Orders, an order detail, History
      (order links resolve), Products, Supplies, Stand sales, Store, Pickups.
- [ ] If any orders exist: an order detail page loads (new columns) and the Orders list
      filter/attention view renders. If a dispute exists, the "Respond by" date appears only when
      Stripe supplied one.
- [ ] Personalised responses stay `private, no-store` and are not served to a second browser;
      private assets are not reachable signed out.
- [ ] Checkout state unchanged from before the release (disabled stays disabled). No test orders
      or synthetic stock were created in production.
- [ ] Record the release: commit SHA, deploy or rollout ID, migration names, backup branch,
      who verified what, and what could not be verified.

## 8. Rollback

- **Application:** restore the previous known-good commit/revision. Do not overwrite inventory data
  with an old build, and never roll back to the old public-content Pages artifact.
- **Schema is forward-only.** Migrations 012 to 017 add columns, indexes and tables and are not reversed.
  After `012`, the previous application version cannot create orders (`orders.subtotal_minor` is
  `NOT NULL` without a default), so an old release is only safe while checkout stays disabled.
  Prefer rolling forward with a fix, or set `CHECKOUT_MODE=disabled`.
- Order lookup kill switch: unset `ORDER_LOOKUP_ENABLED` (or set it to anything but `true`) and
  restart; no deploy is needed. The lookup API then returns 404 without touching the database,
  `/orders` explains, and the links disappear. Reverting the code also works; migration 017 stays.
  Revoking buyer access now lives on the order page (`/inventory/orders/<id>#pickup`); it is
  irreversible, recorded append-only in `admin_operations`, and it also stops lookup grants
  already issued for that order.
- Feature switches that need no code change: `CHECKOUT_MODE=disabled`, `STRIPE_TAX_ENABLED=false`,
  `growth_settings.loyalty_enabled=false`, `growth_settings.referrals_enabled=false`. Do not drop
  tables or delete append-only rows (`payment_events`, `inventory_movements`, `loyalty_ledger`,
  `sample_distributions`, `sample_feedback`).
- Restoring data from the backup branch is a separate, deliberate recovery into a new instance;
  do not restore over live production to undo an application change.
- DNS or webhook routing rollback only applies to a host migration (section 6).

## 9. After release

- [ ] Delete the rehearsal branch; keep the backup branch until the release is accepted.
- [ ] Revoke any CLI login used for Neon or Firebase on a shared machine.
- [ ] Update this file's status line and the [CHANGELOG](../CHANGELOG.md) "Unreleased" section.
- [ ] Confirm no worktrees, scratch databases or release directories with credentials remain.

## Known gaps at the time of writing

- Production CI must be green on the release SHA (section 1); it was green at `ceba7ff`.
- Signed-in inventory pages have not been accepted by a human on UAT.
- Live Stripe checkout, live tax and disputes have only local and test-mode coverage.
- The `workflows` end-to-end project and the database tests run locally, not on hosted UAT.
- Production's current schema level and hosting platform must be confirmed in section 2.

## Public search launch

This follow-on release changes public metadata and checkout configuration, not
inventory workflows or the database schema. Do not promote unrelated inventory
or pickup changes without their own UAT. The authenticated inventory walkthrough
above is for the inventory release; for search, verify signed-out denial and
`noindex` on the inventory sign-in page.

- [ ] Keep UAT non-indexable and off the sitemap. Verify that every UAT hostname
      requires an approved tester to sign in and that regular testers cannot access
      inventory. If enabled, keep sandbox checkout and signed webhooks working there.
- [ ] Verify the reviewed public changes on hosted UAT. In the production Render
      Blueprint set `CHECKOUT_MODE=disabled` and `SITE_INDEXABLE=true`. Live payments
      are a separate rollout. Do not enable indexing by changing only the dashboard.
- [ ] On the production build, confirm that published canonical pages return `200`
      and permit indexing, and that `robots.txt` advertises `/sitemap.xml`. Verify
      that only those public pages appear in the XML sitemap and that carts, checkout,
      search and private routes stay out of it. Check the mobile homepage for sandbox
      wording, staff links and private pickup information.
- [ ] Run Search Console's live URL test. Once Google reports that it can index the
      homepage, submit the sitemap and request indexing for priority URLs.

To roll back search only, set `SITE_INDEXABLE=false` in the production Blueprint
and verify `noindex` and the disabled sitemap after redeploy. Leave access controls
in place.
