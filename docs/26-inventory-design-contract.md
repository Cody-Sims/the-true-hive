# Inventory design contract

Scope: the `/inventory` workspace (`src/pages/inventory/**`, `src/components/admin/**`, the admin and inventory styles). Additive to the existing layer in [`inventory-theme.css`](../src/styles/inventory-theme.css) and [`inventory-controls.css`](../src/styles/inventory-controls.css); no brand change. Light theme only (named exception: no dark theme in `/inventory`).

Status: "target" items below are the contract new work follows; legacy code is tracked, not forced, by the drift check.

## Roles (semantic tokens, not primitives)

- Text: `--inv-text`, `--inv-text-muted` (>= 4.5:1 on surface and tray), `--inv-text-on-accent`.
- Surfaces: `--inv-surface`, `--inv-surface-soft`, `--inv-tray`. Lines: `--inv-line` (decorative), `--inv-line-control` (>= 3:1, for input, chip and tab outlines).
- Tones: `ok info warn bad neutral`, each a bg/line/ink triplet (proven in `.inventory-badge[data-tone]`).
- Space `--inv-space-1..6` = 4/8/12/16/24/32px. Type `xs 12`, `sm 13`, `md 14`, `base 16`, `lg 20` plus existing section/title sizes. Radius: control `.65rem`, card `.95rem`, pill `999px` only. Motion `--inv-dur: 140ms`.
- Breakpoints (literals in `@media`): phone <= 40rem, tablet <= 64rem, desktop above.
- Existing tokens today: `--inventory-focus`, `--inventory-control-min` (2.75rem), `--inventory-micro-size`, card/gutter/flow tokens in the two files above and brand primitives in [`admin.css`](../src/styles/admin.css). Alias legacy names to `--inv-*`; do not add more parallel names.

## Components (one implementation each)

Page header ([`AdminPageHeader.astro`](../src/components/admin/AdminPageHeader.astro)); tabs/segmented nav; filter bar with chips and a visible result count; status badge (`.inventory-badge` with `data-tone`, icon plus text); button (`data-variant` primary/secondary/danger/ghost, min 44px); notice (`role=status` for info/ok, `role=alert` for bad; [`ReadState.astro`](../src/components/admin/ReadState.astro) and feedback boxes are skins of it); empty state (neutral empty, warn unavailable, bad missing, always names the next action); data table/record list (table at tablet and up, labelled cards on phone); [`Pagination.astro`](../src/components/admin/Pagination.astro); form field (label, help, error, control).

## States

Every interactive role defines default, hover, focus-visible, active, disabled, busy (`aria-busy`), invalid and selected/current. Colour is never the only signal. Unknown or unavailable data is never shown as zero.

## Accessibility

Targets >= 44x44 CSS px; text contrast >= 4.5:1; control outlines and focus ring >= 3:1; one focus ring (2px `--inventory-focus`, offset 2px, `forced-colors: active` falls back to `Highlight`); `prefers-reduced-motion` honoured; no horizontal page scroll at 320px; status updates announced; table header associations kept; h1 then h2.

## Intentional differences (not drift)

Public pickup ([`pickup.css`](../src/styles/pickup.css)) and feedback ([`feedback.css`](../src/styles/feedback.css)) keep their own CSS but consume inventory tokens via the remap in `inventory-theme.css`. Print sheets ([`cards-print.css`](../src/styles/cards-print.css)) may use `!important`.

## Verification

1. Drift check: [`scripts/check-inventory-drift.mjs`](../scripts/check-inventory-drift.mjs), baseline [`scripts/inventory-drift-baseline.json`](../scripts/inventory-drift-baseline.json), test [`tests/site/inventory-drift.test.ts`](../tests/site/inventory-drift.test.ts).
2. Component render tests for each kit component and tone.
3. Playwright computed-style checks at 390px and 1280px (targets, focus colour, badge contrast, overflow) alongside the existing specs in [`tests/browser`](../tests/browser).
4. Axe pass on the same routes.

### Drift check

```
npm run check:inventory-drift              # report only, exit 0
node scripts/check-inventory-drift.mjs --strict   # exit 1 on NEW identities
node scripts/check-inventory-drift.mjs --write-baseline
```

Scope: admin/inventory/maker/pickup/locations/growth/feedback/print CSS, `components/admin/*.astro` except `TeamBoard.astro`, `pages/inventory/**/*.astro` (`<style>` bodies only for `.astro`).

| Rule     | Checks                                                                          |
| -------- | ------------------------------------------------------------------------------- |
| R1 / R1b | raw hex in declarations / hex on `--token:` lines (allowed, tracked)            |
| R2       | `var(--x, #hex)` fallbacks                                                      |
| R3, R4   | literal `border-radius`, literal `font-size`                                    |
| R5       | `min-height`/`min-width` literal 16-43px                                        |
| R6       | distinct `outline` values (except `transparent`)                                |
| R7       | `@media (max-width)` values                                                     |
| R8       | `!important` outside `cards-print.css`                                          |
| R9       | `Georgia` in `font-family`/`font`                                               |
| R10      | badge/pill base classes used in markup (and `inventory-state`)                  |
| R11      | notice-like rules with their own `border-left` plus background                  |
| R12      | `<style>` blocks (scoped / `is:global`)                                         |
| R13      | badge/pill/notice/chip/tag/status-like classes in markup with no CSS definition |
| R14      | `components/admin/*.astro` with no importer under `src/`                        |
| R15      | literal rem/px/em in padding/margin/gap                                         |
| R16      | transition durations other than 140ms                                           |

Identity is `rule|file|selector|value`. NEW means the identity is absent from the baseline, so moving a violation to another selector is NEW even when totals are flat. Rebaseline only deliberately (`--write-baseline`), never to silence a failing run. The baseline was measured on `develop`; counts differ from the earlier audit because identities are per file, selector and value.
