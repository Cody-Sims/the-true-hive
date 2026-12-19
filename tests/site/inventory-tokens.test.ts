import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const read = (file: string) => readFile(new URL(file, root), "utf8");

function blockAfter(css: string, opener: RegExp): string {
  const match = opener.exec(css);
  assert.ok(match, `missing ${opener}`);
  let depth = 0;
  for (let i = match.index + match[0].length - 1; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}" && --depth === 0) {
      return css.slice(match.index + match[0].length, i);
    }
  }
  throw new Error(`unterminated ${opener}`);
}

function declarations(block: string): Map<string, string> {
  const map = new Map<string, string>();
  const cleaned = block.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of cleaned.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    map.set(match[1] ?? "", (match[2] ?? "").replace(/\s+/g, " ").trim());
  }
  return map;
}

function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}

function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const css = await read("src/styles/inventory-tokens.css");
const base = declarations(blockAfter(css, /(?<![@\w-]):root\s*\{/));

function token(name: string, tokens = base): string {
  const value = tokens.get(name);
  assert.ok(value, `${name} is not defined`);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  return alias?.[1] ? token(alias[1], tokens) : value;
}

const SURFACES = ["--inv-surface", "--inv-surface-soft", "--inv-tray"];
const TONES = ["ok", "info", "warn", "bad", "neutral"];

test("text and tone pairs meet 4.5:1 and control outlines 3:1", () => {
  for (const surface of SURFACES) {
    for (const text of ["--inv-text", "--inv-text-muted"]) {
      assert.ok(
        contrast(token(text), token(surface)) >= 4.5,
        `${text} on ${surface}`,
      );
    }
    assert.ok(
      contrast(token("--inv-line-control"), token(surface)) >= 3,
      `--inv-line-control on ${surface}`,
    );
    assert.ok(
      contrast(token("--inv-focus"), token(surface)) >= 3,
      `focus ring on ${surface}`,
    );
  }
  for (const tone of TONES) {
    const bg = token(`--inv-tone-${tone}-bg`);
    assert.ok(
      contrast(token(`--inv-tone-${tone}-ink`), bg) >= 4.5,
      `${tone} ink on bg`,
    );
    assert.ok(
      contrast(token(`--inv-tone-${tone}-strong`), bg) >= 3,
      `${tone} strong accent on bg`,
    );
  }
  for (const action of ["--inv-accent", "--inv-accent-hover", "--inv-danger"]) {
    assert.ok(
      contrast(token("--inv-text-on-accent"), token(action)) >= 4.5,
      `${action} with text on accent`,
    );
  }
  assert.ok(
    contrast(token("--inv-text-on-accent"), token("--inv-danger-hover")) >= 4.5,
  );
});

test("prefers-contrast raises muted text and outlines", () => {
  const more = declarations(
    blockAfter(css, /@media \(prefers-contrast: more\)\s*\{/).replace(
      /^\s*:root\s*\{/,
      "",
    ),
  );
  assert.ok(
    contrast(token("--inv-text-muted", more), token("--inv-tray")) >= 7,
  );
  assert.ok(
    contrast(token("--inv-line-control", more), token("--inv-tray")) >= 4.5,
  );
  for (const tone of TONES) {
    assert.ok(
      contrast(
        token(`--inv-tone-${tone}-line`, more),
        token(`--inv-tone-${tone}-bg`),
      ) >= 3,
    );
  }
});

test("the legacy brand names in admin.css are aliases of the canonical tokens", async () => {
  const admin = declarations(
    blockAfter(await read("src/styles/admin.css"), /(?<![@\w-]):root\s*\{/),
  );
  const aliases: Record<string, string> = {
    "--forest": "--inv-text",
    "--muted": "--inv-text-muted",
    "--surface": "--inv-surface",
    "--surface-soft": "--inv-surface-soft",
    "--line": "--inv-line",
    "--paper": "--inv-page",
    "--tomato": "--inv-danger",
    "--input-line": "--inv-line-control",
    "--radius-control": "--inv-radius-control",
    "--radius-card": "--inv-radius-card",
  };
  for (const [legacy, canonical] of Object.entries(aliases)) {
    assert.equal(admin.get(legacy), `var(${canonical})`, legacy);
  }
  assert.doesNotMatch(
    blockAfter(await read("src/styles/admin.css"), /(?<![@\w-]):root\s*\{/),
    /#[0-9a-f]{3,8}\b/i,
  );
});

test("every legacy token name resolves to a canonical --inv token", () => {
  const aliases = [
    "--inventory-muted",
    "--inventory-page-muted",
    "--team-muted",
    "--inventory-line",
    "--inventory-page-line",
    "--inventory-card-line",
    "--inventory-chip-line",
    "--inventory-chip-surface",
    "--inventory-tray",
    "--inventory-focus",
    "--inventory-control-min",
    "--inventory-status-surface",
    "--inventory-status-ink",
    "--inventory-status-line",
    "--inventory-title-size",
    "--inventory-section-size",
  ];
  for (const name of aliases) {
    assert.match(base.get(name) ?? "", /^var\(--inv-[\w-]+\)$/, name);
    assert.doesNotMatch(token(name), /var\(/, `${name} must resolve`);
  }
  assert.equal(token("--inventory-muted"), token("--inv-text-muted"));
  assert.equal(token("--inventory-line"), token("--inv-line"));
});

test("the theme maps pickup tokens and defines no colours of its own", async () => {
  const theme = await read("src/styles/inventory-theme.css");
  assert.doesNotMatch(
    theme.replace(/\/\*[\s\S]*?\*\//g, ""),
    /#[0-9a-f]{3,8}\b/i,
  );
  const pickup = declarations(
    blockAfter(theme, /\.inventory-themed \.pickup-app\s*\{/),
  );
  for (const name of [
    "--pickup-ink",
    "--pickup-muted",
    "--pickup-line",
    "--pickup-paper",
  ]) {
    assert.match(pickup.get(name) ?? "", /^var\(--inv-/, name);
  }
  const used = new Set(
    [...theme.matchAll(/var\((--inv-[\w-]+)/g)].map((m) => m[1] ?? ""),
  );
  for (const name of used)
    assert.ok(base.has(name), `${name} used by theme but not defined`);
  assert.match(theme, /outline:\s*var\(--inv-focus-ring\)/);
});

test("one focus ring, 140ms motion, space/type/radius scales and breakpoints are defined", () => {
  assert.equal(base.get("--inv-focus-width"), "2px");
  assert.equal(base.get("--inv-focus-offset"), "2px");
  assert.equal(
    base.get("--inv-focus-ring"),
    "var(--inv-focus-width) solid var(--inv-focus)",
  );
  assert.equal(base.get("--inv-dur"), "140ms");
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((n) => base.get(`--inv-space-${n}`)),
    ["0.25rem", "0.5rem", "0.75rem", "1rem", "1.5rem", "2rem"],
  );
  assert.deepEqual(
    ["xs", "sm", "md", "base", "lg"].map((n) => base.get(`--inv-text-${n}`)),
    ["0.75rem", "0.8125rem", "0.875rem", "1rem", "1.25rem"],
  );
  assert.equal(base.get("--inv-radius-pill"), "999px");
  assert.equal(base.get("--inv-bp-phone"), "40rem");
  assert.equal(base.get("--inv-bp-tablet"), "64rem");
  assert.equal(base.get("--inv-control-min"), "2.75rem");
  assert.match(
    css,
    /prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{\s*--inv-dur: 0ms/,
  );
});

test("forced-colors block maps focus and keeps borders and selected state", () => {
  const forced = blockAfter(css, /@media \(forced-colors: active\)\s*\{/);
  assert.match(forced, /--inv-focus:\s*Highlight/);
  assert.match(forced, /--inv-line-control:\s*ButtonBorder/);
  assert.match(
    forced,
    /\.inventory-badge[\s\S]*border:\s*1px solid CanvasText/,
  );
  assert.match(forced, /aria-current[\s\S]*outline:\s*2px solid Highlight/);
});

test("raw hex lives only on custom-property lines and the light-only exception is recorded", () => {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const line of body.split("\n")) {
    if (/#[0-9a-f]{3,8}\b/i.test(line))
      assert.match(line, /^\s*--[\w-]+:/, line);
  }
  assert.match(css, /Light theme only/);
});
