import test from "node:test";
import assert from "node:assert/strict";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type {
  Catalog,
  Product,
  ProductVariant,
} from "../../src/domain/catalog.ts";
import type { AdminProduct, AdminProductLine } from "../../src/domain/admin.ts";
import {
  homeSelection,
  matchesCatalogSearch,
  prioritizeProducts,
} from "../../src/domain/catalog-presentation.ts";
import { moduleUrl, render, root } from "./barcode-test-helper.ts";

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

test("the live shelf leads with stocked products while preserving source order and identities", () => {
  const first = product("first-soap", [variant("first-bar", "available")]);
  const sold = product("seasonal", [variant("seasonal-bar", "out_of_stock")]);
  const second = product("second-soap", [
    variant("second-bar", "available"),
    variant("second-wolf", "available"),
  ]);
  const catalog = [first, sold, second];
  const result = homeSelection(catalog);
  assert.equal(result.stocked, true);
  assert.deepEqual(
    result.featured.map((entry) => entry.key),
    ["first-soap", "second-soap"],
  );
  assert.deepEqual(
    result.hero.map((entry) => entry.variant?.key),
    ["first-bar", "second-bar", "second-wolf"],
  );
  assert.equal(result.hero[2]?.product, second);
  assert.deepEqual(
    catalog.map((entry) => entry.key),
    ["first-soap", "seasonal", "second-soap"],
  );
  assert.deepEqual(
    prioritizeProducts(catalog).map((entry) => entry.key),
    ["first-soap", "second-soap", "seasonal"],
  );
});

test("a stocked format wins over a sold-out format without inventing availability for unknown stock", () => {
  const unknown = product("unknown", [variant("unknown-bar", "unverified")]);
  const soap = product("soap", [
    variant("sold-bar", "out_of_stock"),
    variant("ready-wolf", "available"),
  ]);
  const result = homeSelection([unknown, soap]);
  assert.deepEqual(
    result.featured.map((entry) => entry.key),
    ["soap"],
  );
  assert.equal(result.hero[0]?.variant?.key, "ready-wolf");
  assert.equal(homeSelection([unknown]).stocked, false);
});

test("low stock is genuine stock, while concepts and invalid prices never become stocked offers", () => {
  const low = product("low", [
    {
      ...variant("low-bar", "available"),
      stock: { state: "low_stock", remaining: 2 },
    },
  ]);
  const concept = product(
    "concept",
    [variant("concept-bar", "available")],
    "concept",
  );
  const unpriced = product("unpriced", [
    { ...variant("unpriced-bar", "available"), priceMinor: null },
  ]);
  assert.deepEqual(
    homeSelection([concept, unpriced, low]).featured.map((entry) => entry.key),
    ["low"],
  );
  assert.equal(homeSelection([concept, unpriced]).stocked, false);
});

test("an empty catalog stays empty rather than substituting demo products or prices", () => {
  assert.deepEqual(homeSelection([]), {
    stocked: false,
    featured: [],
    hero: [],
  });
});

test("unavailable and unpriced formats produce generic product tiles, not selectable-format promises", () => {
  for (const variants of [
    [variant("sold-bar", "out_of_stock"), variant("sold-wolf", "out_of_stock")],
    [
      {
        ...variant("hidden-bar", "available"),
        stock: { state: "not_offered" } as const,
      },
    ],
    [{ ...variant("unpriced-bar", "available"), priceMinor: null }],
  ]) {
    const selection = homeSelection([product("unavailable", variants)]);
    assert.equal(selection.stocked, false);
    assert.equal(selection.hero.length, 1);
    assert.equal(selection.hero[0]?.variant, undefined);
  }
});

test("public soap cards and details show the exact selected Golden sensory guides without changing private editor previews", async () => {
  for (const [key, scores] of [
    ["coconut-milk-delight", [95, 78, 84]],
    ["the-true-soap", [82, 94, 92]],
  ] as const) {
    const soap = product(key, [variant(`${key}-bar`, "available")]);
    for (const component of ["ProductCard", "ProductProfile"]) {
      const html = await render(`src/components/${component}.astro`, {
        product: soap,
      });
      const meters = [...html.matchAll(/<[^>]+role="meter"[^>]*>/g)].map(
        ([meter]) => ({
          label: meter.match(/aria-label="([^"]+)"/)?.[1],
          score: Number(meter.match(/aria-valuenow="(\d+)"/)?.[1]),
        }),
      );
      assert.deepEqual(
        meters,
        ["Creaminess", "Scent Warmth", "Bar Firmness"].map((label, index) => ({
          label,
          score: scores[index],
        })),
      );
      for (const score of scores)
        assert.match(html, new RegExp(`${score}/100`));
      assert.match(html, /Scent &amp; lather profile/i);
      assert.match(html, /Illustrative sensory guide.*not lab-tested scores/);
      assert.doesNotMatch(html, /Recipe at a glance|listed<\/dd>|<dt>Formats/);
    }
    const editor = await render("src/components/ProductCard.astro", {
      product: soap,
      preview: true,
    });
    assert.doesNotMatch(editor, /role="meter"|data-product-profile/);
  }
});

test("sensory guide scores are not invented for unrelated products or concepts", async () => {
  for (const soap of [
    product("unknown-soap", [variant("unknown-bar", "available")]),
    product("coconut-milk-delight", [], "concept"),
    { ...product("the-true-soap", []), category: "honey" },
  ]) {
    const html = await render("src/components/ProductProfile.astro", {
      product: soap,
    });
    assert.doesNotMatch(
      html,
      /role="meter"|data-product-profile|Recipe at a glance/,
    );
  }
});

test("public cards expose canonical one-item format selection and quick add without enabling unavailable choices", async () => {
  const soap = product("quick-soap", [
    variant("quick-bar", "available"),
    { ...variant("quick-wolf", "available"), priceMinor: 1250 },
    variant("quick-sold", "out_of_stock"),
  ]);
  const card = await render("src/components/ProductCard.astro", {
    product: soap,
  });

  assert.match(card, /data-catalog-card/);
  assert.match(card, /data-quick-add/);
  assert.match(card, /type="hidden" name="quantity" value="1"/);
  assert.match(card, /data-card-image="quick-wolf"/);
  assert.match(card, /value="quick-sold"[^>]*disabled/);
  assert.doesNotMatch(card, /href="[^"]*#ingredients"/);
  const editor = await render("src/components/ProductCard.astro", {
    product: soap,
    preview: true,
  });
  assert.doesNotMatch(editor, /data-add-to-cart|data-quick-add/);
});

test("product ingredients offer a separate full-width grid without changing plain ordered ingredient rendering", async () => {
  const html = await render("src/components/ProductIngredients.astro", {
    ingredients: ["Coconut Oil", "Lye", "<b>Owner supplied ingredient</b>"],
    grid: true,
    soapRecipe: true,
  });
  assert.match(html, /id="ingredients"/);
  assert.match(html, /class="ingredient-grid/);
  assert.match(html, /&lt;b&gt;Owner supplied ingredient&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /saponification/);
  assert.doesNotMatch(html, /zero lye|lab-tested/);
});

test("non-soap ingredient grids do not infer a soap recipe from a shared ingredient name", async () => {
  const html = await render("src/components/ProductIngredients.astro", {
    ingredients: ["Beeswax"],
    grid: true,
  });
  assert.match(html, /<strong>Beeswax<\/strong>/);
  assert.doesNotMatch(html, /soap recipe/);
});

test("matchesCatalogSearch matches line title, scent label, ingredients, variant labels, and core fields", () => {
  const peppermint: Product = {
    ...product("the-true-peppermint-soap", [
      { ...variant("peppermint-bar", "available"), label: "4 oz Wolf Mold" },
    ]),
    title: "The True Peppermint Soap",
    summary: "Crisp morning pour.",
    details: ["Cured four weeks"],
    ingredients: ["Distilled Water", "Local Beeswax", "Peppermint Oil"],
    lineKey: "the-true-soap",
    lineSlug: "the-true-soap",
    lineTitle: "The True Soap",
    scentLabel: "Cool Peppermint",
  };

  for (const term of [
    "the true soap",
    "cool peppermint",
    "beeswax",
    "wolf mold",
    "morning pour",
    "cured four",
    "soap",
    "  PEPPERMINT  ",
  ]) {
    assert.equal(
      matchesCatalogSearch(peppermint, term),
      true,
      `expected match for ${term}`,
    );
  }
  assert.equal(matchesCatalogSearch(peppermint, ""), true);
  assert.equal(matchesCatalogSearch(peppermint, "goat milk"), false);
});

test("ProductCard and ProductProfile render DB-backed merchandising for any new scent and fall back to soap-sensory only when null", async () => {
  const customScent = {
    ...product("the-true-peppermint-soap", [
      variant("peppermint-bar", "available"),
    ]),
    title: "The True Peppermint Soap",
    summary: "Fallback summary",
    lineKey: "the-true-soap",
    lineSlug: "the-true-soap",
    lineTitle: "The True Soap",
    scentLabel: "Peppermint",
    merchandising: {
      badge: "Crisp Mint",
      hook: "Cooling peppermint poured in our distilled-water beeswax base.",
      story: "A bracing peppermint pour built on our flagship base.",
      notes: ["Garden Peppermint", "Local Beeswax"],
      scores: [84, 88, 91] as [number, number, number],
    },
  } as Product;

  const cardHtml = await render("src/components/ProductCard.astro", {
    product: customScent,
  });
  assert.match(cardHtml, /Crisp Mint/);
  assert.match(cardHtml, /Cooling peppermint poured/);
  assert.match(cardHtml, /Garden Peppermint/);
  assert.match(cardHtml, /The True Soap/);
  assert.match(cardHtml, /84\/100/);
  assert.match(cardHtml, /88\/100/);
  assert.match(cardHtml, /91\/100/);

  const partialScent = {
    ...customScent,
    key: "the-true-cinnamon-soap",
    merchandising: {
      badge: "Warm Spice",
      notes: ["Ceylon Cinnamon"],
    },
  } as Product;
  const partialProfile = await render("src/components/ProductProfile.astro", {
    product: partialScent,
    showScentNotes: true,
  });
  assert.match(partialProfile, /Ceylon Cinnamon/);
  assert.doesNotMatch(partialProfile, /role="meter"/);

  const legacyNull = {
    ...product("the-true-soap", [variant("true-bar", "available")]),
    merchandising: null,
  } as Product;
  const legacyCard = await render("src/components/ProductCard.astro", {
    product: legacyNull,
  });
  assert.match(legacyCard, /The Original Bar/);
  assert.match(legacyCard, /82\/100/);
});

test("/goods renders Explore by Soap Line strip, supports ?line=<slug> filter and 400 on invalid format, and uses expanded search", async () => {
  const lines = [
    {
      key: "the-true-soap",
      slug: "the-true-soap",
      title: "The True Soap",
      baseSummary: "Distilled water & local beeswax base",
      baseDescription: "Our original beeswax bar base.",
      category: "soap" as const,
      displayOrder: 1,
    },
    {
      key: "coconut-milk-soap",
      slug: "coconut-milk-soap",
      title: "Coconut Milk Soap",
      baseSummary: "Creamy coconut milk, shea & mango butter",
      baseDescription: "Rich creamy lather.",
      category: "soap" as const,
      displayOrder: 2,
    },
  ];
  const catalog: Catalog = {
    source: "database",
    lines,
    products: [
      {
        ...product("the-true-soap", [
          { ...variant("true-4oz", "available"), label: "4 oz Bar" },
        ]),
        title: "The True Soap — Vanilla & Tonka",
        summary: "Flagship bar",
        ingredients: ["Distilled Water", "Beeswax"],
        lineKey: "the-true-soap",
        lineSlug: "the-true-soap",
        lineTitle: "The True Soap",
        scentLabel: "Vanilla & Tonka",
      } as Product,
      {
        ...product("coconut-milk-delight", [
          { ...variant("coco-wolf", "available"), label: "4 oz Wolf Mold" },
        ]),
        title: "Coconut Milk Delight",
        summary: "Creamy coconut bar",
        ingredients: ["Coconut Milk", "Mango Butter"],
        lineKey: "coconut-milk-soap",
        lineSlug: "coconut-milk-soap",
        lineTitle: "Coconut Milk Soap",
        scentLabel: "Warm Teawood",
      } as Product,
    ],
  } as Catalog;

  const indexPage = await renderCatalogPage(
    "src/pages/goods/index.astro",
    "http://127.0.0.1/goods",
    catalog,
  );
  assert.equal(indexPage.status, 200);
  assert.match(indexPage.html, /Explore by Soap Line/i);
  assert.match(indexPage.html, /href="\/goods\/lines\/the-true-soap"/);
  assert.match(indexPage.html, /Distilled water &amp; local beeswax base/);
  assert.match(indexPage.html, /Vanilla &amp; Tonka/);
  assert.match(indexPage.html, /href="\/goods\/the-true-soap"/);

  const filtered = await renderCatalogPage(
    "src/pages/goods/index.astro",
    "http://127.0.0.1/goods?line=coconut-milk-soap&view=in-stock",
    catalog,
  );
  assert.equal(filtered.status, 200);
  assert.match(filtered.html, /Coconut Milk Delight/);
  assert.doesNotMatch(filtered.html, /The True Soap — Vanilla &amp; Tonka/);
  assert.match(filtered.html, /line=coconut-milk-soap/);

  const ingredientSearch = await renderCatalogPage(
    "src/pages/goods/index.astro",
    "http://127.0.0.1/goods?q=Mango+Butter",
    catalog,
  );
  assert.equal(ingredientSearch.status, 200);
  assert.match(ingredientSearch.html, /Coconut Milk Delight/);
  assert.doesNotMatch(
    ingredientSearch.html,
    /The True Soap — Vanilla &amp; Tonka/,
  );

  const badLine = await renderCatalogPage(
    "src/pages/goods/index.astro",
    "http://127.0.0.1/goods?line=BAD_LINE",
    catalog,
  );
  assert.equal(badLine.status, 400);
});

test("/goods/lines/[slug] renders dedicated soap line collection page and returns 404 for unknown slug", async () => {
  const catalog = {
    source: "database",
    lines: [
      {
        key: "the-true-soap",
        slug: "the-true-soap",
        title: "The True Soap",
        baseSummary: "Distilled water & local beeswax base",
        baseDescription:
          "Our original distilled-water formula poured with local beeswax.",
        category: "soap",
        displayOrder: 1,
      },
    ],
    products: [
      {
        ...product("the-true-soap", [variant("true-4oz", "available")]),
        title: "The True Soap",
        lineKey: "the-true-soap",
        lineSlug: "the-true-soap",
        lineTitle: "The True Soap",
        scentLabel: "Vanilla & Tonka",
      },
      {
        ...product("coconut-milk-delight", [variant("coco-4oz", "available")]),
        title: "Coconut Milk Delight",
        lineKey: "coconut-milk-soap",
        lineSlug: "coconut-milk-soap",
        lineTitle: "Coconut Milk Soap",
        scentLabel: "Warm Teawood",
      },
    ],
  } as unknown as Catalog;

  const found = await renderCatalogPage(
    "src/pages/goods/lines/[slug].astro",
    "http://127.0.0.1/goods/lines/the-true-soap",
    catalog,
  );
  assert.equal(found.status, 200);
  const main = found.html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? "";
  assert.match(main, /aria-label="Breadcrumb"/);
  assert.match(main, /href="\/goods"/);
  assert.match(main, /The True Soap/);
  assert.match(main, /Our original distilled-water formula/);
  assert.doesNotMatch(main, /Coconut Milk Delight/);

  const missing = await renderCatalogPage(
    "src/pages/goods/lines/[slug].astro",
    "http://127.0.0.1/goods/lines/unpublished-line",
    catalog,
  );
  assert.equal(missing.status, 404);
});

test("/goods/[slug] renders accessible Same-Line Scent Switcher when >= 2 published sibling scents exist and uses DB-backed story", async () => {
  const catalog: Catalog = {
    source: "database",
    lines: [
      {
        key: "the-true-soap",
        slug: "the-true-soap",
        title: "The True Soap",
        baseSummary: "Distilled water & local beeswax base",
        baseDescription: "Flagship base.",
        category: "soap",
        displayOrder: 1,
      },
    ],
    products: [
      {
        ...product("the-true-soap", [variant("true-bar", "available")]),
        title: "The True Soap",
        lineKey: "the-true-soap",
        lineSlug: "the-true-soap",
        lineTitle: "The True Soap",
        scentLabel: "Vanilla & Tonka",
        merchandising: {
          story: "Custom DB story for our original beeswax bar.",
        },
      },
      {
        ...product("the-true-peppermint-soap", [
          variant("peppermint-bar", "available"),
        ]),
        title: "The True Peppermint Soap",
        lineKey: "the-true-soap",
        lineSlug: "the-true-soap",
        lineTitle: "The True Soap",
        scentLabel: "Peppermint",
      },
    ],
  };

  const detail = await renderCatalogPage(
    "src/pages/goods/[slug].astro",
    "http://127.0.0.1/goods/the-true-soap",
    catalog,
  );
  assert.equal(detail.status, 200);
  assert.match(detail.html, /Custom DB story for our original beeswax bar\./);
  assert.match(
    detail.html,
    /<nav[^>]*aria-label="Choose a scent in The True Soap"/,
  );
  assert.match(
    detail.html,
    /href="\/goods\/the-true-soap"[^>]*aria-current="page"[^>]*>[\s\S]*?Vanilla &amp; Tonka/,
  );
  assert.match(
    detail.html,
    /href="\/goods\/the-true-peppermint-soap"[^>]*>[\s\S]*?Peppermint/,
  );
  assert(
    detail.html.indexOf("Choose a scent in The True Soap") <
      detail.html.indexOf("data-add-to-cart"),
    "scent switcher should appear right above format selection",
  );

  const soloDetail = await renderCatalogPage(
    "src/pages/goods/[slug].astro",
    "http://127.0.0.1/goods/the-true-soap",
    { ...catalog, products: [catalog.products[0]!] },
  );
  assert.equal(soloDetail.status, 200);
  assert.doesNotMatch(soloDetail.html, /data-scent-switcher/);
});

test("ProductForm exposes optional line, scent label, merchandising, and draft-only base formula prefill", async () => {
  const lineWithTemplate: AdminProductLine = {
    key: "the-true-soap",
    slug: "the-true-soap",
    title: "The True Soap",
    baseSummary: "Distilled water & local beeswax base",
    baseDescription: "Flagship base.",
    category: "soap",
    baseRecipeTemplate: {
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      ingredients: [{ supplyKey: "olive-oil", quantity: 16, unit: "oz" }],
    },
    displayOrder: 1,
    active: true,
    published: true,
    revision: 1,
  };
  const adminProduct: AdminProduct = {
    key: "the-true-peppermint-soap",
    slug: "the-true-peppermint-soap",
    title: "The True Peppermint Soap",
    summary: "Cooling peppermint pour.",
    details: [],
    ingredients: ["Distilled Water"],
    category: "soap",
    imageKey: "soap",
    kind: "active",
    status: "draft",
    revision: 2,
    lineKey: "the-true-soap",
    scentLabel: "Peppermint",
    merchandising: {
      badge: "Crisp Mint",
      hook: "Cooling peppermint.",
      story: "A cool peppermint bar.",
      notes: ["Peppermint", "Beeswax"],
      scores: [84, 88, 91],
    },
    variants: [],
  };

  const withTemplate = await render("src/components/admin/ProductForm.astro", {
    product: adminProduct,
    lines: [lineWithTemplate],
  });
  assert.match(withTemplate, /name="lineKey"/);
  assert.match(withTemplate, /value="the-true-soap"[^>]*selected/);
  assert.match(withTemplate, /name="scentLabel"[^>]*value="Peppermint"/);
  assert.match(
    withTemplate,
    /name="merchandisingBadge"[^>]*value="Crisp Mint"/,
  );
  assert.match(withTemplate, /name="merchandisingNotes"/);
  assert.match(withTemplate, /data-prefill-line-recipe/);
  assert.match(withTemplate, /Prefill base formula from line \(draft only\)/);

  const withoutTemplate = await render(
    "src/components/admin/ProductForm.astro",
    {
      product: adminProduct,
      lines: [{ ...lineWithTemplate, baseRecipeTemplate: null }],
    },
  );
  assert.doesNotMatch(withoutTemplate, /data-prefill-line-recipe/);
});
