import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildInquiryDraft } from "../../src/client/inquiry-draft.ts";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("inquiry draft exposes plain text for the copy fallback", () => {
  const result = buildInquiryDraft({
    name: "Sam",
    email: "sam@example.com",
    type: "colony-removal",
    message: "Bees in a wall",
  });
  if (!result.ok) return assert.fail("draft should be valid");
  assert.match(result.text, /^Name: Sam\nReply-to email: sam@example.com\n/);
  assert.ok(result.text.endsWith("Bees in a wall"));
  assert.ok(!result.text.includes("\r"));
});

test("404 offers shop, services, contact and rewards links", async () => {
  const page = await read("src/pages/404.astro");
  for (const href of ["/goods", "/services", "/contact", "/rewards"]) {
    assert.ok(page.includes(`href="${href}"`), href);
  }
  assert.match(page, /href="\/goods">\s*Explore the goods\s*</);
  assert.match(page, /href="\/services">\s*Beekeeping\s*</);
  assert.ok(page.includes("noindex") || page.includes("notFound"));
});

test("privacy keeps related policies discoverable and accessibility is dated", async () => {
  const page = await read("src/pages/privacy.astro");
  assert.match(page, /title="Privacy policy"/);
  assert.match(page, /href="\/refunds"/);
  assert.match(page, /href="\/pickup"/);
  assert.match(page, /id="terms"/);
  assert.match(await read("src/pages/accessibility.astro"), /Last reviewed/);
});

test("feedback controls meet the 44px target", async () => {
  const css = await read("src/styles/feedback.css");
  assert.match(css, /\.feedback-preset-chip \{\s*min-height: 2\.75rem/);
});
