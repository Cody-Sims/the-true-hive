# Sharing and CI/CD

Status: **administrator-only design/planning access implemented in the repository; live retirement and host transition require an authorized rollout**. The earlier public review publication policy is superseded. No infrastructure changes are implied by this document.

## Application access boundary

The public business site remains at `https://thetruehive.com/`. Inventory
(`/inventory/`), the studio (`/prototypes/`), raw Markdown (`/docs/`, `/README.md`,
`/CHANGELOG.md`) and dependent design assets use the same origin and server-side
administrator gate. Unlisted application routes are private by default; required
storefront APIs and exact login/enrollment/session/logout handlers have explicit
exceptions. First-party static assets and Astro's generated image optimizer
remain public for storefront rendering; private studio files never enter that
static/image pipeline. Database readiness is private; process-only liveness stays public.

Google identity alone is insufficient. Existing Firebase project/issuer,
verified email, TOTP, fresh sign-in, seven-day session, active database
membership and revocation checks remain in force. A single host-only `__Host-`
session unlocks all workspaces and enables administrator navigation on the public
site. Logout/revocation applies everywhere. No Domain cookie or frontend-only
authorization is used. Private and personalized HTML responses are private,
no-store and vary by Cookie.

The studio and pinned Markdown parser are bundled only into the native server.
They are never copied to `dist-site/client/`. Direct file requests require the
same administrator session as the viewer. Validated relative private `returnTo`
paths preserve a requested workspace after login; absolute, sibling-host,
protocol-relative and encoded path aliases are rejected or use the safe default.

## Mandatory retirement of public Pages

**The currently deployed Pages site is not secured by editing this repository.**
Its workflow-based deployment uses `main`, source `/`, with
`preview.thetruehive.com` as the custom hostname. It previously published
prototype HTML, raw planning documents and assets without authentication.

`npm run build:pages` now creates only:

- `index.html`: a fixed redirect/link to `https://thetruehive.com/prototypes/`.
- `404.html`: the same harmless redirect for all historical deep paths.
- `.nojekyll` and a build marker containing no private source list.

The builder removes recognized old generated output before writing replacement
files and refuses symlink/unrecognized output directories. `npm run check:pages`
rejects extra files, private source metadata or noncanonical redirects.
`.github/workflows/pages.yml` deploys **only this replacement artifact**.
Historical document/asset requests therefore receive harmless fallback HTML or
404 after replacement, not a copy of the old source. Deep-link destination state
is intentionally not preserved by static Pages; administrators can navigate
within the authenticated studio. There is no static authentication mechanism.

Required authorized rollout:

1. Prepare the canonical native application and Firebase/domain configuration
   using [the operations runbook](14-development-and-operations.md#canonical-administrator-rollout).
2. Merge through required checks and explicitly verify successful deployment
   of the redirect-only Pages workflow on `main`. **This publication is mandatory
   to replace old unauthenticated files**, including direct `/docs/*.md`,
   `/README.md`, `/CHANGELOG.md`, `/prototypes/*.html`, module and asset URLs.
   If replacement cannot be completed promptly, an authorized operator must
   unpublish/disable Pages instead; do not leave the old artifact serving.
3. Check both the custom hostname and GitHub project-site URLs. Old paths must
   return only canonical redirect HTML or harmless 404, never document/design
   content. Existing browser/download/archive copies cannot be recalled.
4. Optionally move `preview` to the existing native app only after domain/quota
   approval. The app supports fixed-origin GET/HEAD legacy redirects; mutations
   are denied. Pages replacement/unpublication is still required: moving DNS
   alone does not remove the GitHub-hosted deployment.
5. If disabling/removing the Pages custom domain, coordinate Pages binding and
   the `preview` CNAME; never leave dangling DNS pointing at an unclaimed Pages
   domain. Preserve account-issued domain-verification TXT, MX/SPF and all
   unrelated records. Do not change repository visibility or email routing.

## Public GitHub source is a separate boundary

`Cody-Sims/the-true-hive` **is still a public repository**. Current source,
historical published documents, commits and any downloaded copies remain
publicly accessible through GitHub even after all application URLs require
administrator access. This change protects served application URLs, not source
confidentiality or previously disclosed information.

The owner must decide repository visibility separately before storing
confidential business material in Git. No visibility change, history scrub,
secret migration, paid service or live infrastructure change is authorized by
this implementation. Never commit credentials, private customer data or
confidential terms. Review future public commits accordingly.

## Local development and gates

`npm run dev` serves the native app on `http://127.0.0.1:4321`. Showcase mode
needs no database; private routes remain unavailable until the real isolated
Firebase/MFA/membership configuration is supplied. For enabled local admin use
development mode and the matching loopback `SITE_URL`; there is no bypass.
`npm run preview` on port 4173 serves only the redirect-only artifact.
Never serve the repository root or expose a local design-only preview helper.

Run `npm test`, `npm run check:links`, `npm run build:pages` and
`npm run check:pages` for studio/Pages changes. Native app gates include format,
Astro checking, site tests, native build/artifact inspection and browser tests.
Database tests require an isolated `true_hive_test` fixture. See the runbook for
the exact commands and separate provider/owner rehearsals.

Pull requests build/check without deployment; reviewed `main` updates and manual
main runs publish the replacement through the `github-pages` environment.
Only that deployment job has Pages-write/OIDC privileges. Official actions stay
pinned; build jobs retain read-only repository permissions.

## Google App Hosting rollout

`develop` is the integration branch for UAT; protected `main` is the production
branch. Promote reviewed `develop` changes to `main` only after hosted
acceptance on the candidate and all required branch checks. Until the UAT
backend is linked to GitHub, release a reviewed `develop` revision manually.
An explicitly approved worktree preview is not a production promotion.

### GitHub branch automation

The UAT backend currently uses manual source deployments. Do not bind it to a
branch until the reviewed UAT candidate is on that branch and a linked build
can reproduce the working UAT configuration.

1. Prepare a reviewed, deployable `develop` commit containing the App Hosting
   build/start configuration. Put UAT-only values and Secret Manager references
   in `apphosting.uat.yaml`, and set the backend's environment name to `uat`.
   Follow [Firebase's environment override guide](https://firebase.google.com/docs/app-hosting/multiple-environments).
   Do not commit credentials or add production secrets to this project.
2. In the existing UAT backend's **Settings → Deployment**, connect GitHub
   using [App Hosting's source deployment guide](https://firebase.google.com/docs/app-hosting/alt-deploy).
   Authorize the GitHub App for this repository only. Select `develop` as the
   live branch and the repository root as the app root. Keep automatic rollouts
   off while verifying one manual rollout from the exact `develop` commit.
3. After the linked build and UAT checks pass, enable
   [automatic rollouts](https://firebase.google.com/docs/app-hosting/rollouts#change-rollout-settings).
   First require reviewed changes and passing checks before updates to
   `develop`: App Hosting then builds pushes to the branch directly rather than
   waiting for a separate GitHub Actions deploy job. Firebase build and usage
   charges still apply. Do not also run manual deploys for the same revision.
4. While production is on Render, keep `main` and `autoDeployTrigger: checksPass`
   as declared in `render.yaml`. [Render deploys after CI passes](https://render.com/docs/deploys#automatic-deploys).
   Local checks do not publish required GitHub statuses. If the required checks
   cannot run, leave the production promotion blocked; do not bypass protections
   or switch Render to deploy on any commit. After a separate production
   migration, a production App Hosting backend can track `main` with its own
   environment and secrets.

### Manual UAT release from `develop`

Use this path while the existing UAT backend has no linked GitHub repository.
`apphosting:rollouts:create --git-commit` requires a linked repository and
cannot release an unlinked source backend.

1. Coordinate one release operator and check that no build or rollout is
   already in progress. Fetch `origin/develop`. Record the reviewed full commit
   SHA, verify that it is the current remote tip, and check its formatter, type
   checks, relevant browser tests, and `npm run build:apphosting` with the UAT
   build configuration. Do not deploy from a dirty checkout or roll out merely
   to test whether a candidate builds.
2. From the repository, create a clean release directory and archive the
   reviewed commit, not the working directory. Record the archive checksum.

   ```sh
   release_sha="$(git rev-parse --verify 'origin/develop^{commit}')"
   release_dir="$(mktemp -d)"
   git archive --format=tar --output="$release_dir/source.tar" "$release_sha"
   shasum -a 256 "$release_dir/source.tar"
   mkdir "$release_dir/source"
   tar -xf "$release_dir/source.tar" -C "$release_dir/source"
   ```

3. Use the existing, verified UAT configuration for that upload. When no
   backend environment is selected, merge the approved UAT settings into the
   extracted `apphosting.yaml` **only in the release directory**. The baseline
   manifest does not supply `HIVE_HOSTING_ENV` or the canonical UAT `SITE_URL`,
   which must both be available at build and runtime. Keep indexing off,
   checkout disabled, and the UAT-only upstream hostname, Firebase project,
   and database bindings from the last successful UAT release. Preserve
   existing Secret Manager **references** and their availability; never
   retrieve secret values, add `.env` files, or copy production settings into
   the upload. If the known-good configuration or its isolation cannot be
   verified, stop rather than guessing values or creating new credentials.

   For tester access, provision a 32-byte random code encoded as 64 lowercase
   hexadecimal characters in the **UAT** project's Secret Manager. The release
   overlay binds the pinned version as `UAT_TESTER_GATE` with `availability:
   [RUNTIME]`; do not add it to production or build settings. Grant access to
   this secret only to the verified UAT runtime identity as needed, and share
   the code only with approved testers through the team's secret store. A
   tester session lasts eight hours and confers no inventory permissions.
   Administrators can choose administrator sign-in from `/uat-access` and use
   an authorized UAT Google identity and authenticator without a tester code.
   This reuses the verified UAT inventory session; shopper accounts cannot
   unlock UAT.
   Rotate the code and deploy the new pinned version to revoke tester sessions.
   Never paste the code or session cookie into issue reports, logs, or shell
   arguments.
4. Save this CLI-only config as `firebase.uat-deploy.json` in the extracted
   `source` directory. Check that the release contains only archived source
   plus the reviewed App Hosting configuration overlay, then deploy only the
   existing UAT backend:

   ```json
   {
     "apphosting": {
       "backendId": "the-true-hive-uat",
       "rootDir": ".",
       "ignore": [".git", "node_modules", "firebase.uat-deploy.json"]
     }
   }
   ```

   ```sh
   cd "$release_dir/source"
   firebase deploy --project the-true-hive-uat \
     --only apphosting:the-true-hive-uat \
     --config firebase.uat-deploy.json --message "develop $release_sha" \
     --non-interactive
   ```

5. Record the build and rollout IDs against the commit and archive checksum.
   Confirm that the successful build serves traffic at `uat.thetruehive.com`,
   then run the UAT checks under [Rollout and cutover checks](#rollout-and-cutover-checks).
   On failure, inspect the build or rollout and verify which build is still
   serving before retrying. Do not change production or repeat an upload whose
   rollout status is unknown.

### Private pickup rehearsal

Use the private Cloud Run worker for synthetic pickup on
`uat.thetruehive.com`. Human Inventory sign-in still requires MFA. The
`true-hive-uat-rehearsal` service account is keyless and can invoke only the
specific jobs granted to it; it does not receive database secrets or permission
to update jobs or run them with overrides.

1. Build the reviewed worker commit with
   `scripts/uat-pickup-worker.Dockerfile` in the UAT project. Pin both jobs to
   the resulting image digest. The private worker uses the existing UAT runtime
   identity and the `DATABASE_URL`, `ADMIN_DATABASE_URL`, `STRIPE_SECRET_KEY`,
   and `STRIPE_WEBHOOK_SECRET` Secret Manager references from the verified
   serving revision. Never export these values into a job manifest. Set
   `UAT_REHEARSAL_DB_HOST` to the verified Neon host without `-pooler` and
   `UAT_REHEARSAL_DB_PATH` to its database path (including the leading `/`).
   Preserve the UAT origin, noindex, `stripe-test`, and both stock location
   bindings to `uat-test-stock`. Configure one task, no automatic retries,
   and a bounded timeout. Grant `roles/run.invoker` on these jobs only, not at
   project level.
2. Invoke the setup job with `UAT_PICKUP_STEP=setup`. It creates or reuses the
   active `uat-test-pickup` point and enables customer scheduling, but refuses
   if it finds an active point outside the rehearsal. Use Playwright with a
   fresh synthetic buyer to pay by Stripe Sandbox card, return to the
   storefront, book a slot, and verify the booking persists after reload.
3. Pin the collection job to that one paid order with
   `UAT_PICKUP_STEP=collect`, `UAT_PICKUP_ORDER` (the order UUID), and
   `UAT_PICKUP_BUYER_EMAIL` (the same `truehive-uat-*` address at
   `example.com` used at checkout). Only the deployment operator can pin a new
   order. The worker verifies the booking, Stripe state, buyer, and stock
   location before recording collection. Its success means the audited
   physical and committed balances changed once and an exact replay made no
   additional change. Reload the buyer return page to confirm **Pickup
   complete**.
4. Record the source revision, image digest, and execution IDs in the rehearsal
   evidence. If an execution is interrupted, read its terminal status and
   inspect the audited receipt before retrying. Do not remove ledger entries.
   To stop access, remove the job-level runner binding; use the authenticated
   Pickup Desk to disable scheduling if the rehearsal environment needs to
   close. Do not touch production IAM, checkout, or stock.

### Rollout and cutover checks

Render remains the production origin until hosted UAT passes and the domain
is cut over. Use **Firebase App Hosting**, not a classic Firebase Hosting
rewrite: [classic rewrites forward only `__session`](https://firebase.google.com/docs/hosting/manage-cache#using-cookies),
while this application uses separate admin, member, guest-order and referral
cookies. App Hosting provides the managed HTTPS edge; do not provision a
separate load balancer. [Blaze billing is required](https://firebase.google.com/docs/app-hosting/costs);
zero minimum instances and a low maximum reduce exposure but do not cap charges.

1. Use the `the-true-hive-uat` Firebase project and an App Hosting backend in
   `us-central1`. Configure a reviewed candidate rollout; keep automatic
   rollouts disabled during verification. The App Hosting build runs the
   native Astro build and public-artifact check from `apphosting.yaml`.
   Only deploy reviewed source; do not upload a working directory containing
   credentials or local artifacts.
2. Set `HIVE_HOSTING_ENV=uat` and `SITE_URL=https://uat.thetruehive.com` at
   both build and runtime. Keep `SITE_INDEXABLE=false`. A
   showcase catalog presents a snapshot of published soap details without
   live stock, checkout, or inventory access. It can verify public rendering,
   but does **not** qualify as acceptance. For functional UAT use a
   separate synthetic Neon database, UAT-only Firebase identities and media,
   and separate Stripe test credentials and webhook destination. Set
   `CATALOG_SOURCE=database` and bind the dedicated read-only `DATABASE_URL`
   at runtime. Stock in UAT is synthetic; checkout remains disabled until
   the Stripe test setup is ready. Enable
   inventory and configure credentials at runtime only. See the [runtime
   configuration](14-development-and-operations.md#runtime-configuration) and
   [commerce rollout](14-development-and-operations.md#live-payments--growth-engine-rollout-migrations-012-and-013).
   Store credentials in Secret Manager, never in the checked-in YAML.
   At runtime, set `APP_HOSTING_UPSTREAM_HOST` to the exact Cloud Run hostname
   used by the App Hosting edge (no scheme, port, or wildcard). Keep Cloud Run
   invocation authenticated and verify direct unauthenticated requests are
   denied. The app maps that one upstream host back to the already validated
   canonical origin; it does not change `Origin`, session or CSRF checks.
3. Before changing DNS, verify public routes and `/api/health/live`; admin
   sign-in, MFA, and logout; member sign-in; guest checkout and pickup in the
   same browser; referrals; and signed Stripe test payment/refund webhooks,
   including after idle time. Confirm personalized responses remain
   `private, no-store` and cannot be served to a second browser, and private
   assets are inaccessible while signed out. A real Stripe sandbox rehearsal
   is separate from local simulation.
4. For production, deploy only reviewed `main` to the `the-true-hive` Firebase
   project with `HIVE_HOSTING_ENV=production` and build/runtime
   `SITE_URL=https://thetruehive.com`. Retain the existing Neon database,
   session and signing configuration, and verified inventory access. Apply
   the required forward migrations and grants only after checking compatibility
   with the Render rollback revision. Provision and verify an authenticated
   scheduled job invoking `npm run checkout:reconcile` before enabling
   automated checkout; App Hosting does not run the in-process timer. Keep
   the existing checkout mode unless a separate live-payment rollout is
   approved.
5. Follow the [App Hosting domain migration flow](https://firebase.google.com/docs/app-hosting/custom-domain#migrate-domain)
   and preserve all unrelated Porkbun DNS records. Keep Render available
   during propagation and verification. Roll back by restoring the prior DNS
   records and webhook routing if needed; do not roll back inventory data.
   Avoid running independent reconciliation schedules on both environments.

## Recovery

Do not roll back to the old public-content Pages artifact or a native revision
that exposes private routes. Keep redirect-only Pages (or authorized
unpublication) during an application rollback. Disable administration if needed
while leaving the storefront/liveness available; do not restore inventory data
to undo an application change. Restore only reviewed application/configuration
state with the canonical access boundary intact.

Porkbun remains authoritative DNS. Apex/www already target the existing Render
service; previous preview CNAME setup and certificates were not changed by this
repository work. Email remains deferred; preserve existing mail/TXT records.

### Email is deferred, not configured

The planned future business address is **`contact@thetruehive.com`**. The owner's
instruction remains **no mail forwarding or mailbox setup now**. No alias,
hosted mailbox, billing purchase, SMTP credential or email-routing change is
included. DNS alone does not establish that a forwarding destination exists or
receives mail. Use the approved phone and configured social profiles instead.

When email becomes necessary, evaluate a real
[Porkbun hosted mailbox](https://kb.porkbun.com/article/24-how-to-set-up-email-hosting-services) or Google
Workspace if the Gmail web interface is required.
[Porkbun forwarding](https://kb.porkbun.com/article/10-how-to-set-up-email-forwarding-service)
describes inbound forwarding, not custom-domain outgoing mail. The previously
pasted free Gmail SMTP workaround is not the selected architecture:
[Google's announced changes](https://support.google.com/mail/answer/17101213?hl=en)
remove third-party Gmail "Send as" starting January 2027, while Google-hosted
Gmail/Workspace identities are distinguished in that guidance.

Choose sending/receiving ownership, retention and forwarding behavior before
activation. Keep destination inboxes, mailbox passwords, provider keys and
recovery details out of the public repository. Sending, receiving, SPF/DKIM/DMARC
and reply authentication require an actual end-to-end test, not just DNS records.
