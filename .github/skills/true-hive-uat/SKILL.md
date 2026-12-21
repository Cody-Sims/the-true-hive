---
name: true-hive-uat
description: "Verifies changes on the isolated True Hive UAT deployment. Use when rehearsing hosted releases, validating UAT admin or checkout, or distinguishing local simulation from deployed acceptance; not for local-only tests or production cutover."
license: MIT
metadata:
  version: "1.2.0"
  author: "True Hive contributors"
  tier: "core"
---

# True Hive hosted UAT

## Preflight

1. Use the approved `develop` revision for regular UAT releases. For an explicitly authorized candidate preview, identify the head and exact included worktree changes; do not treat that preview as evidence for a different `develop` revision. Inspect the current rollout and requested acceptance cases before drawing conclusions.
2. Read the [App Hosting runbook](../../../docs/12-sharing-and-deployment.md#google-app-hosting-rollout) for deployment and recovery, and the [operations guide](../../../docs/14-development-and-operations.md) for access and commerce prerequisites. Target only `https://uat.thetruehive.com` and the `the-true-hive-uat` Firebase project and backend. Keep production, DNS, production identities and stock unchanged. The separate tester gate protects UAT content; it does not grant inventory privileges or replace `noindex`.
3. Before any hosted writes, prove that the configured catalog uses the isolated UAT Neon database and that any writer targets the same database with a separate non-owner role. Use synthetic stock, appointments, and order data. Keep Google Auth, membership, TOTP enrollment, and sessions separate from production. Never use an auth bypass or transfer a real account's browser state to automation.

## Use the right test layer

| What changed | Evidence to gather |
| --- | --- |
| Configuration, rendering, or behavior | Run affected `tests/site` cases and the repository formatter and Astro check. |
| PostgreSQL state, migrations, or grants | Run `npm run test:db` against a disposable local database. Use the actual UAT runtime-role preflight separately for hosted readiness. |
| Browser UI or private workflows | Build with `npm run build:site` and inspect with `npm run check:site-artifact`; run the relevant `npm run test:e2e` project or spec against local fixtures. For the separate full-stack simulator use `npm run test:e2e:workflows` with its disposable database. |
| Hosted service, real Google sign-in, or actual Stripe delivery | Verify the deployed revision and the real integrations below. Local fixtures, simulated providers, and a health response are not substitutes. |

## Hosted acceptance

- Confirm public liveness at `/api/health/live`, signed-out denial for the storefront and catalog, and noindex with no sitemap. With a disposable tester session, confirm the database-backed catalog contains the expected synthetic data and that inventory and readiness still require separate administrator access. Repeat the anonymous storefront and catalog checks after the authenticated visit.
- Test browser journeys in disposable contexts with synthetic identities and stock. For UI changes check desktop and mobile, keyboard navigation, overflow, and console and network failures. Keep saved evidence free of tokens, account identifiers, or authenticator data.
- For admin changes, verify the Google prompt, denial without UAT membership, and an authorized operator completing TOTP and reaching inventory. The operator enters identity credentials and authenticator codes privately. A prompt opening or a membership grant is not authenticated acceptance.
- Leave checkout disabled unless hosted Stripe sandbox testing is explicitly in scope. Use only a sandbox test key and the signing secret for the UAT webhook in Secret Manager. Before calling payment ready, verify the real hosted card journey, failure or expiry, signed delivery and replay, refund, and stock and pickup behavior as applicable. Test orders must be sandbox objects, not production charges. A return page alone is not proof of settlement.
- After a rollout, verify its actual status and rerun the affected deployed routes. Name the URL and revision, distinguish local from hosted evidence, and list gaps. Stop if the target or credential scope cannot be proven. `main` is the production promotion target, not a UAT source. Do not merge to `main` or cut over production from this workflow.

## Routing examples

- Use for “Check this change on our staging site,” “Verify Google admin login on UAT,” or “Rehearse the Stripe webhook on the test storefront.”
- Do not use for “Run the catalog unit test locally” or “Move production DNS to Firebase.”
