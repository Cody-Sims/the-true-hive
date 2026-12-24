import test from "node:test";
import assert from "node:assert/strict";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type {
  Catalog,
  Product,
  ProductVariant,
} from "../../src/domain/catalog.ts";
import { moduleUrl, root } from "./barcode-test-helper.ts";

async function renderCatalogPage(
  path: string,
  url: string,
  catalog: Catalog,
): Promise<{ status: number; html: string }> {
  const inline = (source: string) =>
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const cache = new Map<string, Promise<string>>();
  cache.set(
    new URL("src/server/catalog.ts", root).href,
    Promise.resolve(
      inline(`
    const catalog = ${JSON.stringify(catalog)};
    export class CatalogUnavailableError extends Error {}
    export async function getCatalog() { return catalog; }
    export async function getProduct(_config, slug) {
      return catalog.products.find(product => product.slug === slug) ?? null;
    }
  `),
    ),
  );
  cache.set(
    "astro:assets",
    Promise.resolve(
      inline(`
    import { createComponent, render, spreadAttributes } from ${JSON.stringify(import.meta.resolve("astro/compiler-runtime"))};
    export const Image = createComponent((_result, props) => render\`<img\${spreadAttributes(props)}>\`);
  `),
    ),
  );
  const component = await import(await moduleUrl(new URL(path, root), cache));
  const container = await AstroContainer.create();
  const parsed = new URL(url);
  const response = await container.renderToResponse(component.default, {
    request: new Request(url),
    params: { slug: parsed.pathname.split("/").filter(Boolean).at(-1) ?? "" },
    locals: { nonce: "loopback-catalog-fixture" },
  });
  return { status: response.status, html: await response.text() };
}

function product(
  key: string,
  variants: ProductVariant[],
  kind: Product["kind"] = "active",
): Product {
  return {
    key,
    slug: key,
    title: key,
    summary: "",
    details: [],
    category: "soap",
    imageKey: "soap",
    kind,
    variants,
  };
}
function variant(
  key: string,
  state: "available" | "out_of_stock" | "unverified",
): ProductVariant {
  return {
    key,
    label: key,
    currency: "USD",
    priceMinor: 1000,
    stock: { state },
  };
}
const goods = (products: Product[]) =>
  renderCatalogPage(
    "src/pages/goods/index.astro",
    "https://thetruehive.com/goods",
    {
      source: "database",
      products,
    },
  );

test("goods headline and chips follow the actual stock mix", async () => {
  const stocked = await goods([product("a", [variant("a1", "available")])]);
  assert.match(stocked.html, /Small-batch soaps in stock/);
  assert.doesNotMatch(stocked.html, /ready along US-411/);

  const unverified = await goods([
    product("b", [variant("b1", "unverified")]),
    product("c", [variant("c1", "unverified")], "concept"),
  ]);
  assert.match(
    unverified.html,
    /Choose a soap; we confirm availability at pickup/,
  );
  assert.doesNotMatch(unverified.html, /Small-batch soaps in stock/);
  assert.match(unverified.html, /Confirmed at pickup/);
  assert.doesNotMatch(unverified.html, /Check Stock/);
  assert.match(unverified.html, /Coming soon/);
  assert.match(unverified.html, /Not yet available/);
  assert.doesNotMatch(unverified.html, /Seasonal Radar|Concept product/);

  const none = await goods([product("d", [variant("d1", "out_of_stock")])]);
  assert.match(none.html, /Small-batch soaps, coming soon/);
});
