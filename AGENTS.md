# True Hive repository guide

- Work on the current active branch after fetching remote refs. Inspect the worktree and preserve unrelated changes.
- Integrate feature work into `develop` for UAT. Promote reviewed, UAT-accepted changes to `main` for production; do not merge around required checks or branch protection.
- This is a Node 24 Astro app. Make the smallest change that preserves existing routes, access boundaries, and stored data. Use the committed npm lockfile.
- Keep secrets, live customer data, real stock counts, and authentication material out of code, tests, logs, screenshots, and prompts. Use synthetic fixtures for automated checks.

## Testing and UAT

- Start with regressions for changed behavior. Use the smallest relevant test command from `package.json`, plus `npm run format:check` and `npm run check` for application code. See [CI](.github/workflows/site.yml) and the [operating guide](docs/14-development-and-operations.md) for broader gates.
- Use a disposable local `TEST_DATABASE_URL` for database tests. Never point a local fixture or test runner at the hosted UAT or production database.
- For hosted UAT, release rehearsal, or deciding what counts as deployed evidence, use the [True Hive UAT skill](.github/skills/true-hive-uat/SKILL.md). The [deployment runbook](docs/12-sharing-and-deployment.md) owns platform configuration and cutover.
- Report what passed locally, what was verified on the deployed UAT revision, and what remains blocked. A passing fixture is not hosted acceptance.
