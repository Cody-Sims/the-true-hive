# Inventory token migration (hex, scale and alias mapping)

Companion to [`26-inventory-design-contract.md`](26-inventory-design-contract.md). The contract defines the roles; this note is the lookup the sweep uses to replace literals with tokens from [`src/styles/inventory-tokens.css`](../src/styles/inventory-tokens.css). Rules: replace by role, not by eye; where a hex differs from the token by a few steps (for example `#fffefb`), snap to the token and accept the shift; strip `var(--x, #hex)` fallbacks because the token file always loads (and never reaches the public site); verify contrast with `tests/site/inventory-tokens.test.ts` and `tests/site/inventory-design-a11y.test.ts`.

## Top 12 hex values to tokens

Counts are literal occurrences in `src/**/*.{css,astro}` of the working tree when this note was written (after the first sweep pass). The original audit measured 759 raw hex literals in 261 distinct values, led by these twelve.

| Hex       | Seen as                                                          | Token                                                                                      | Note                                                            |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `#233b30` | text, primary button fill, icon ink (31)                         | `--inv-text` (text), `--inv-accent` (button/active fill)                                   | Same colour as brand `--forest`.                                |
| `#d9dece` | card and row borders (19)                                        | `--inv-line`                                                                               | Decorative only; control outlines use `--inv-line-control`.     |
| `#fffefb` | card/panel surface (29)                                          | `--inv-surface`                                                                            | Snap to `#fffdf7` (one step).                                   |
| `#596a52` | muted text (20)                                                  | `--inv-text-muted`                                                                         | 5.7:1 on surface, 4.9:1 on tray.                                |
| `#fffdf7` | card surface (20)                                                | `--inv-surface`                                                                            | The canonical surface.                                          |
| `#a63226` | danger text/fill, focus ring, error accent (21 + `--tomato` use) | `--inv-danger` (fill), `--inv-focus` (ring), `--inv-tone-bad-strong` (accent bar/icon)     | Choose by role; text on bad tint uses `--inv-tone-bad-ink`.     |
| `#596851` | muted-text fallback (2)                                          | `--inv-text-muted`                                                                         | Duplicate of `#596a52`; delete the fallback.                    |
| `#165e3d` | success green text/border (13)                                   | `--inv-tone-ok-ink` (text on ok tint), `--inv-tone-ok-strong` (border, icon, solid accent) | Notices and the samples/growth status boxes.                    |
| `#fafbf6` | soft panel (1)                                                   | `--inv-surface-tint`                                                                       | Snap to `#fcfdf8`.                                              |
| `#1e6238` | success green (2)                                                | `--inv-tone-ok-strong`                                                                     | Same role as `#165e3d`.                                         |
| `#184a2d` | success ink (3)                                                  | `--inv-tone-ok-ink`                                                                        | Already the badge ink.                                          |
| `#f7f8f2` | chip surface (2)                                                 | `--inv-surface-soft`                                                                       | Snap to `#f5f7ef`; `--inventory-chip-surface` is the old alias. |

## Next tier (same method)

| Hex                                        | Token                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `#ffffff`                                  | `--inv-surface` (or `--inv-text-on-accent`)                                  |
| `#f5f7ef`                                  | `--inv-surface-soft`                                                         |
| `#fcfdf8`                                  | `--inv-surface-tint`                                                         |
| `#d5dec7`, `#cfd6c2`, `#c8d2b8`, `#e4e9db` | `--inv-line` (decorative) or `--inv-line-control` when it outlines a control |
| `#b7c3a5`, `#aebba2`, `#9fa997`            | `--inv-line-control` (3.5:1; was 1.8:1)                                      |
| `#dbeddf`, `#e2f0e6`                       | `--inv-tone-ok-bg`                                                           |
| `#fdecea`, `#fbeae7`, `#fdf0ee`, `#fbe9e5` | `--inv-tone-bad-bg`                                                          |
| `#8a1f14`, `#6e1f17`, `#7c2418`, `#7a2216` | `--inv-tone-bad-ink`                                                         |
| `#e8ae42`, `#f4cd60` (alerts, highlights)  | `--inv-tone-warn-line` / `--inv-tone-warn-bg` (check contrast first)         |
| `#f5efe4`, `#f7f2e4`                       | `--inv-tone-neutral-bg` / `--inv-page`                                       |

## Scales

| Literal                              | Token                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------- |
| spacing `.25 .5 .75 1 1.5 2rem`      | `--inv-space-1..6` (snap values within 1px)                               |
| radius `.5 .6 .65 .7 .75rem`         | `--inv-radius-control` (`.65rem`)                                         |
| radius `.85 .9 .95 1rem`             | `--inv-radius-card` (`.95rem`)                                            |
| radius `999px`, `2rem`               | `--inv-radius-pill`                                                       |
| font-size `.75rem`                   | `--inv-text-xs` (captions only)                                           |
| font-size `.76-.82rem`               | `--inv-text-sm` (13px; data on phone never smaller)                       |
| font-size `.84-.9rem`                | `--inv-text-md`                                                           |
| font-size `.94-1.05rem`              | `--inv-text-base`                                                         |
| font-size `1.15-1.35rem`             | `--inv-text-lg`                                                           |
| `transition` 120/130/150/160/220ms   | `var(--inv-dur) var(--inv-ease)` (140ms)                                  |
| `box-shadow` card/raised/inset       | `--inv-shadow-1` / `-2` / `-inset`; buttons `--inv-shadow-control`        |
| `max-width` 459-760px                | `40rem`; 820-1180px: `64rem`; nav: `900px`                                |
| `outline: 3px solid var(--tomato…)`  | `outline: var(--inv-focus-ring); outline-offset: var(--inv-focus-offset)` |
| `min-height` 2.15-2.5rem on controls | `var(--inv-control-min)` (2.75rem)                                        |

## Legacy aliases

Defined in `inventory-tokens.css`; migrate users, then delete the alias: `--inventory-muted`, `--inventory-page-muted`, `--team-muted` (to `--inv-text-muted`); `--inventory-line`, `--inventory-page-line`, `--inventory-card-line` (to `--inv-line`); `--inventory-chip-line` (to `--inv-line-control`); `--inventory-chip-surface` (to `--inv-surface-soft`); `--inventory-tray` (to `--inv-tray`); `--inventory-focus` (to `--inv-focus`); `--inventory-status-*` (to the neutral tone); `--inventory-title-size`, `--inventory-section-size` (to `--inv-text-title`, `--inv-text-xl`). The pickup remap in `inventory-theme.css` (`--pickup-*`) stays as the sanctioned bridge for `pickup.css`.

## Accessibility modes

`inventory-tokens.css` carries the groundwork: `forced-colors: active` maps the ring to `Highlight`, tone borders to `CanvasText`, and marks `[aria-current]` / `[aria-pressed="true"]` / `[aria-selected="true"]` with an outline; `prefers-contrast: more` darkens muted text, lines and tone borders; `prefers-reduced-motion` sets `--inv-dur` to 0ms. Light theme only is a named exception (no dark theme in `/inventory`).

## Verification

`node --test tests/site/inventory-tokens.test.ts` (contrast, aliases, focus token, forced-colors block); `INVENTORY_UI_BROWSER_TESTS=1 node --test tests/site/inventory-design-a11y.test.ts` (eleven routes at 390 and 1280: targets, focus ring, badge/notice and outline contrast, overflow, forced colors, reduced motion, axe); `npm run check:inventory-drift` for the ratchet.
