import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Product } from "../../src/domain/catalog.ts";
import { render, root } from "./barcode-test-helper.ts";

function product(variantKeys: string[]): Product {
  return {
    key: "multi-soap",
    slug: "multi-soap",
    title: "Multi Soap",
    summary: "Summary",
    category: "soap",
    kind: "active",
    imageKey: "soap",
    details: [],
    variants: variantKeys.map((key, index) => ({
      key,
      label: key,
      currency: "USD",
      priceMinor: 1000 + index,
      stock: { state: "available" },
    })),
  } as unknown as Product;
}

test("multi-variant cards link to options instead of a single add button", async () => {
  const multi = await render("src/components/ProductCard.astro", {
    product: product(["a", "b"]),
  });
  assert.match(multi, /Choose options/);
  assert.doesNotMatch(multi, /data-quick-add/);
  const single = await render("src/components/ProductCard.astro", {
    product: product(["a"]),
  });
  assert.match(single, /data-quick-add/);
  assert.doesNotMatch(single, /Choose options/);
});

test("cart add feedback is short, links to the cart and announces via role=status", async () => {
  const client = await readFile(new URL("src/client/cart.ts", root), "utf8");
  assert.match(client, /"Added to your cart\. "/);
  assert.match(client, /data-cart-toast/);
  assert.match(client, /setAttribute\("role", "status"\)/);
});

test("cart page states tax and shows a total line", async () => {
  const page = await readFile(new URL("src/pages/cart.astro", root), "utf8");
  assert.match(page, /cart-tax-note/);
  assert.match(page, /Total today/);
});
