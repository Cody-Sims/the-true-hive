import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const hexCount = (text: string) =>
  (text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length;

const BASELINE = { "site.css": 19, "golden.css": 66, "rewards.css": 0 };

test("public CSS hex literals do not exceed the baseline", () => {
  for (const [file, max] of Object.entries(BASELINE)) {
    const count = hexCount(read(`src/styles/${file}`));
    assert.ok(count <= max, `${file} has ${count} hex literals (max ${max})`);
  }
});

test("site.css defines the canonical and off-token palette tokens", () => {
  const css = read("src/styles/site.css");
  for (const token of [
    "--ink",
    "--accent",
    "--highlight",
    "--site-nav-deep",
    "--site-art-soap",
    "--site-rule-olive",
    "--stock-badge-ink",
    "--form-error",
  ]) {
    assert.match(css, new RegExp(`${token}:`), `${token} missing`);
  }
});

test("rewards.css uses tokens without hex fallbacks", () => {
  assert.doesNotMatch(read("src/styles/rewards.css"), /var\(--[a-z-]+,\s*#/);
});
