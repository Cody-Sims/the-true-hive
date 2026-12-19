import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (name: string) =>
  readFileSync(`src/components/admin/${name}.astro`, "utf8");

test("count form fields use the shared Field with unique, wired ids", () => {
  const source = read("CountForm");
  assert.match(source, /import Field from "\.\/Field\.astro"/);
  assert.equal(source.match(/<Field\b/g)?.length, 3);
  assert.match(source, /aria-describedby=\{`\$\{fid\}-reason-help`\}/);
  assert.doesNotMatch(source, /<label>/);
});

test("product merchandising fields use the shared Field and keep names", () => {
  const source = read("ProductForm");
  for (const name of [
    "merchandisingBadge",
    "merchandisingHook",
    "merchandisingScoreCreaminess",
    "merchandisingScoreWarmth",
    "merchandisingScoreFirmness",
    "merchandisingStory",
    "merchandisingNotes",
  ])
    assert.ok(source.includes(name), name);
  assert.match(source, /<Field\b/);
});
