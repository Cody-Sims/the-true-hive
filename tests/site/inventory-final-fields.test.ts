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

test("variant rows use wrapping Fields so cloned templates never repeat ids", () => {
  const source = read("VariantFields");
  assert.equal(source.match(/<Field\b/g)?.length, 6);
  assert.equal(source.match(/\n\s+wrap\n/g)?.length, 6);
  for (const name of ["variantKey", "sku", "label", "scent"])
    assert.ok(source.includes(`name="${name}"`), name);
  assert.doesNotMatch(source, /<label>\s*<span>(Variant|SKU|Scent)/);
});

test("product form fields use the shared Field with help slots and keep names", () => {
  const source = read("ProductForm");
  assert.doesNotMatch(source, /class="admin-field pf-field"/);
  for (const name of [
    "title",
    "key",
    "slug",
    "summary",
    "details",
    "ingredients",
    "category",
    "imageKey",
    "kind",
    "stripeTaxCode",
    "taxBehavior",
  ])
    assert.match(source, new RegExp(`name="${name}"`), name);
  for (const label of [
    "Product key",
    "Store URL name",
    "Summary",
    "Details",
    "Ingredients",
    "Category",
    "Placeholder illustration",
    "Record type",
    "Stripe tax code",
    "Tax behavior",
  ])
    assert.ok(
      source.includes(`<FieldHelp slot="help" label="${label}">`),
      label,
    );
  assert.match(source, /aria-label="Tax behavior"/);
});
