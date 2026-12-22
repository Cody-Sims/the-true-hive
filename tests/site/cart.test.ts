import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import {
  parseCart,
  serializeCart,
  updateCart,
  resolveCart,
  stockLabel,
  pricedVariants,
  money,
} from "../../src/domain/cart.ts";
import type { Catalog, Product } from "../../src/domain/catalog.ts";
import { createCartCheckout } from "../../src/client/cart-checkout.ts";

const root = new URL("../../", import.meta.url);

function scriptUrl(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

interface PageFixture {
  presentation?: {
    enabled: boolean;
    mode?: "disabled" | "stripe-test" | "stripe-live";
    locationKey?: string | null;
  };
  purchasesEnabled?: boolean;
}

async function compileFixtureModule(
  file: URL,
  fixture: PageFixture,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    // The checkout return page reads the member session; no member signs in during these renders.
    if (file.pathname.endsWith("/server/auth/member.ts"))
      return scriptUrl(
        "export async function readMemberSession() { return null; }",
      );
    if (file.pathname.endsWith("/server/commerce/config.ts")) {
      const presentation = fixture.presentation ?? {
        enabled: false,
        locationKey: null,
      };
      return scriptUrl(
        `export const getCheckoutPresentation = () => (${JSON.stringify(presentation)});`,
      );
    }
    if (
      file.pathname.endsWith("/server/storefront.ts") &&
      fixture.purchasesEnabled !== undefined
    ) {
      const presentation = fixture.presentation ?? {
        enabled: false,
        locationKey: null,
      };
      const mode =
        presentation.mode ??
        (presentation.enabled ? "stripe-test" : "disabled");
      const purchasesEnabled = fixture.purchasesEnabled;
      const checkoutEnabled = purchasesEnabled && mode !== "disabled";
      const state = !purchasesEnabled
        ? "closed"
        : mode !== "disabled"
          ? "open"
          : "unconfigured";
      return scriptUrl(
        `export async function getStorefrontStatus() { return ${JSON.stringify({
          purchasesEnabled,
          checkoutEnabled,
          checkoutMode: mode,
          state,
        })}; }`,
      );
    }
    const source = await readFile(file, "utf8");
    let code = file.pathname.endsWith(".astro")
      ? transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        }).code
      : file.pathname.endsWith(".ts")
        ? stripTypeScriptTypes(source, { mode: "transform" })
        : source;
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.endsWith("?url") || item.specifier.endsWith(".webp")
          ? scriptUrl(`export default ${JSON.stringify(item.specifier)}`)
          : item.specifier.startsWith(".")
            ? await compileFixtureModule(
                new URL(item.specifier, file),
                fixture,
                cache,
              )
            : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return scriptUrl(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

async function renderAstro(
  relativePath: string,
  options: {
    props?: Record<string, unknown>;
    fixture?: PageFixture;
    url?: string;
  } = {},
) {
  const component = await import(
    await compileFixtureModule(
      new URL(`src/${relativePath}`, root),
      options.fixture ?? {},
    )
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props: options.props ?? {},
    request: new Request(
      new URL(options.url ?? "/cart", "https://thetruehive.com"),
    ),
    locals: { nonce: "cart-mode-test" },
  });
}

function mainOf(html: string): string {
  const match = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/);
  assert(match?.[1], "expected a <main> landmark");
  return match[1];
}

function product(): Product {
  return {
    key: "soap",
    slug: "soap",
    title: "Test fixture soap",
    summary: "Not production inventory",
    details: [],
    category: "soap",
    imageKey: "soap",
    kind: "active",
    variants: [
      { key: "soap-bar", label: "Bar", priceMinor: 725, currency: "USD" },
      { key: "soap-pair", label: "Pair", priceMinor: 1400, currency: "USD" },
    ],
  };
}

test("cart persistence strips untrusted prices and details and merges bounded duplicate IDs", () => {
  const parsed = parseCart(
    JSON.stringify({
      version: 1,
      customer: "must not persist",
      lines: [
        { variantKey: "soap-bar", quantity: 2, priceMinor: 1 },
        { variantKey: "soap-bar", quantity: 3, stock: 999 },
      ],
    }),
  );
  assert.deepEqual(parsed.lines, [{ variantKey: "soap-bar", quantity: 5 }]);
  assert.deepEqual(JSON.parse(serializeCart(parsed.lines)), {
    version: 1,
    lines: [{ variantKey: "soap-bar", quantity: 5 }],
  });
});

test("corrupt, oversized and future cart payloads recover safely with no invented lines", () => {
  for (const raw of [
    "{",
    "null",
    "[]",
    '{"version":2,"lines":[]}',
    " ".repeat(8193),
  ]) {
    assert.deepEqual(parseCart(raw), { lines: [], recovered: true });
  }
  assert.deepEqual(parseCart(null), { lines: [], recovered: false });
  const lines = [
    { variantKey: "<script>", quantity: 1 },
    { variantKey: "bad-number", quantity: "3" },
    { variantKey: "huge", quantity: 101 },
    { variantKey: "negative", quantity: -2 },
    { variantKey: "fraction", quantity: 1.5 },
    ...Array.from({ length: 22 }, (_, i) => ({
      variantKey: `valid-${i}`,
      quantity: 1,
    })),
  ];
  const parsed = parseCart(JSON.stringify({ version: 1, lines }));
  assert.equal(parsed.recovered, true);
  assert.equal(parsed.lines.length, 20);
  assert.deepEqual(parsed.lines[0], { variantKey: "valid-0", quantity: 1 });
  assert.deepEqual(
    parseCart(
      JSON.stringify({
        version: 1,
        lines: [
          { variantKey: "soap-bar", quantity: 90 },
          { variantKey: "soap-bar", quantity: 20 },
        ],
      }),
    ).lines,
    [{ variantKey: "soap-bar", quantity: 100 }],
  );
});

test("adding merges distinct variants, editing/removing keeps bounds and never mutates callers", () => {
  const initial = [{ variantKey: "soap-bar", quantity: 2 }];
  const merged = updateCart(initial, "soap-bar", 3, "add");
  assert.deepEqual(merged, [{ variantKey: "soap-bar", quantity: 5 }]);
  assert.equal(initial[0]!.quantity, 2);
  const pair = updateCart(merged, "soap-pair", 1, "add");
  assert.equal(pair.length, 2);
  assert.deepEqual(updateCart(pair, "soap-bar", 0), [
    { variantKey: "soap-pair", quantity: 1 },
  ]);
  assert.throws(() => updateCart(merged, "soap-bar", 100, "add"), /100/);
  assert.throws(() => updateCart(merged, "bad key", 1), /variant/i);
  assert.throws(() => updateCart(merged, "soap-bar", NaN), /quantity/i);
  const full = Array.from({ length: 20 }, (_, i) => ({
    variantKey: `variant-${i}`,
    quantity: 1,
  }));
  assert.throws(() => updateCart(full, "another", 1, "add"), /20/);
  assert.equal(updateCart(full, "variant-0", 2).length, 20);
});

test("cart display always resolves canonical prices and preserves missing/unpriced/concept lines", () => {
  const soap = product();
  const catalog: Catalog = { source: "database", products: [soap] };
  const lines = [{ variantKey: "soap-bar", quantity: 2 }];
  assert.equal(resolveCart(lines, catalog).subtotalMinor, 1450);
  soap.variants[0]!.priceMinor = 875;
  assert.equal(resolveCart(lines, catalog).subtotalMinor, 1750);
  assert.equal(money(875), "$8.75");
  soap.variants[0]!.priceMinor = null;
  assert.equal(resolveCart(lines, catalog).subtotalMinor, null);
  assert.match(resolveCart(lines, catalog).lines[0]!.issue!, /price/i);
  soap.kind = "concept";
  assert.equal(pricedVariants(soap).length, 0);
  assert.equal(resolveCart(lines, catalog).canCheckout, false);
  catalog.products = [];
  assert.match(resolveCart(lines, catalog).lines[0]!.issue!, /no longer/i);
  assert.match(resolveCart(lines, null).lines[0]!.issue!, /unavailable/i);
  assert.equal(resolveCart([], catalog).canCheckout, false);
});

test("stock presentation discloses only valid low counts and blocks known unavailable variants", () => {
  const soap = product();
  const variant = soap.variants[0]!;
  const projected = variant as unknown as {
    stock?: { state: string; remaining?: number };
  };
  const catalog: Catalog = { source: "database", products: [soap] };
  const lines = [{ variantKey: variant.key, quantity: 2 }];
  projected.stock = { state: "low_stock", remaining: 3 };
  assert.equal(stockLabel(variant), "Only 3 left");
  assert.equal(resolveCart(lines, catalog).canCheckout, true);
  assert.equal(
    resolveCart([{ ...lines[0]!, quantity: 4 }], catalog).canCheckout,
    false,
  );
  for (const remaining of [0, 6, 100, NaN]) {
    projected.stock = { state: "low_stock", remaining };
    assert.equal(stockLabel(variant), "Availability unverified");
    assert.equal(resolveCart(lines, catalog).canCheckout, false);
  }
  projected.stock = { state: "available", remaining: 42 };
  assert.equal(stockLabel(variant), "Available");
  projected.stock = { state: "out_of_stock" };
  assert.equal(stockLabel(variant), "Sold out");
  assert.equal(resolveCart(lines, catalog).canCheckout, false);
  projected.stock = { state: "not_offered" };
  assert.equal(resolveCart(lines, catalog).canCheckout, false);
  projected.stock = { state: "unverified" };
  assert.equal(resolveCart(lines, catalog).canCheckout, false);
});

test("cart page renders mode-aware copy, attributes, and policy disclosure across disabled, stripe-test, and stripe-live", async () => {
  const liveHtml = await (
    await renderAstro("pages/cart.astro", {
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-live",
          locationKey: "madisonville",
        },
        purchasesEnabled: true,
      },
      url: "/cart",
    })
  ).text();
  const liveMain = mainOf(liveHtml);
  assert.match(liveMain, /data-checkout-mode="stripe-live"/);
  assert.match(liveMain, /data-test-enabled="true"/);
  assert.match(liveMain, /Secure checkout/);
  assert.match(
    liveMain,
    /Card payment processed securely by Stripe\. Applicable tax and receipt details are confirmed during checkout\./,
  );
  assert.match(liveMain, /Proceed to checkout/);
  assert.match(liveMain, /Retry checkout/);
  assert.match(liveMain, /href="\/refunds"/);
  assert.match(liveMain, /href="\/pickup"/);
  assert.doesNotMatch(
    liveMain,
    /Stripe test checkout|no real payment|TEST checkout/i,
  );

  const livePausedMain = mainOf(
    await (
      await renderAstro("pages/cart.astro", {
        fixture: {
          presentation: {
            enabled: true,
            mode: "stripe-live",
            locationKey: "madisonville",
          },
          purchasesEnabled: false,
        },
        url: "/cart",
      })
    ).text(),
  );
  assert.match(livePausedMain, /data-checkout-mode="stripe-live"/);
  assert.match(livePausedMain, /data-test-enabled="false"/);
  assert.match(livePausedMain, /resume an existing checkout/i);
  assert.doesNotMatch(livePausedMain, /test checkout|no real payment/i);

  const testMain = mainOf(
    await (
      await renderAstro("pages/cart.astro", {
        fixture: {
          presentation: {
            enabled: true,
            mode: "stripe-test",
            locationKey: "test-sandbox",
          },
          purchasesEnabled: true,
        },
        url: "/cart",
      })
    ).text(),
  );
  assert.match(testMain, /data-checkout-mode="stripe-test"/);
  assert.match(testMain, /data-test-enabled="true"/);
  assert.match(testMain, /Stripe test checkout/);
  assert.match(testMain, /Test mode — no real payment/);
  assert.match(testMain, /Continue to TEST checkout/);
  assert.match(testMain, /Retry the same TEST checkout/);

  const disabledMain = mainOf(
    await (
      await renderAstro("pages/cart.astro", {
        fixture: {
          presentation: { enabled: false, mode: "disabled", locationKey: null },
          purchasesEnabled: false,
        },
        url: "/cart",
      })
    ).text(),
  );
  assert.match(disabledMain, /data-checkout-mode="disabled"/);
  assert.match(disabledMain, /data-test-enabled="false"/);
  assert.match(disabledMain, /Online checkout isn't open here/);
  assert.doesNotMatch(disabledMain, /data-cart-checkout/);
});

test("checkout return and cancel pages switch cleanly between stripe-live and stripe-test copy", async () => {
  const liveReturn = await (
    await renderAstro("pages/checkout/return.astro", {
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-live",
          locationKey: "madisonville",
        },
      },
      url: "/checkout/return",
    })
  ).text();
  assert.match(
    liveReturn,
    /<title>Back from checkout \| The True Hive<\/title>/,
  );
  assert.match(
    liveReturn,
    /<meta name="description" content="Check your checkout status and arrange local pickup for a paid order\.">/,
  );
  const liveReturnMain = mainOf(liveReturn);
  assert.match(liveReturnMain, /data-checkout-mode="stripe-live"/);
  assert.match(liveReturnMain, /Secure checkout via Stripe/);
  assert.match(liveReturnMain, /href="\/refunds"/);
  assert.match(liveReturnMain, /href="\/pickup"/);
  assert.doesNotMatch(
    liveReturnMain,
    /test checkout|no real payment|test order/i,
  );

  const testReturn = await (
    await renderAstro("pages/checkout/return.astro", {
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-test",
          locationKey: "test-sandbox",
        },
      },
      url: "/checkout/return",
    })
  ).text();
  assert.match(
    testReturn,
    /<title>Back from test checkout \| The True Hive<\/title>/,
  );
  assert.match(mainOf(testReturn), /Stripe test checkout — no real payment/);

  const liveCancel = await (
    await renderAstro("pages/checkout/cancel.astro", {
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-live",
          locationKey: "madisonville",
        },
      },
      url: "/checkout/cancel",
    })
  ).text();
  assert.match(
    liveCancel,
    /<meta name="description" content="Review your cart and checkout status before trying again\.">/,
  );
  const liveCancelMain = mainOf(liveCancel);
  assert.match(liveCancelMain, /Secure checkout via Stripe/);
  assert.match(liveCancelMain, /href="\/refunds"/);
  assert.match(liveCancelMain, /data-checkout-mode="stripe-live"/);
  assert.doesNotMatch(liveCancelMain, /test checkout|no real payment/i);

  const testCancel = await (
    await renderAstro("pages/checkout/cancel.astro", {
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-test",
          locationKey: "test-sandbox",
        },
      },
      url: "/checkout/cancel",
    })
  ).text();
  assert.match(
    testCancel,
    /<meta name="description" content="Review your cart and Stripe test checkout status\.">/,
  );
  assert.match(mainOf(testCancel), /Stripe test checkout — no real payment/);
});

test("legacy TestCheckout component renders only in stripe-test and never in stripe-live or disabled", async () => {
  const soap = product();
  const availability = { "soap-bar": "available" };
  const liveByProp = await (
    await renderAstro("components/TestCheckout.astro", {
      props: {
        product: soap,
        enabled: true,
        checkoutMode: "stripe-live",
        availability,
      },
    })
  ).text();
  assert.doesNotMatch(liveByProp, /id="test-checkout"/);

  const liveByRuntime = await (
    await renderAstro("components/TestCheckout.astro", {
      props: { product: soap, enabled: true, availability },
      fixture: {
        presentation: {
          enabled: true,
          mode: "stripe-live",
          locationKey: "madisonville",
        },
      },
    })
  ).text();
  assert.doesNotMatch(liveByRuntime, /id="test-checkout"/);

  const disabledByProp = await (
    await renderAstro("components/TestCheckout.astro", {
      props: {
        product: soap,
        enabled: true,
        checkoutMode: "disabled",
        availability,
      },
    })
  ).text();
  assert.doesNotMatch(disabledByProp, /id="test-checkout"/);

  const testByProp = await (
    await renderAstro("components/TestCheckout.astro", {
      props: {
        product: soap,
        enabled: true,
        checkoutMode: "stripe-test",
        availability,
      },
    })
  ).text();
  assert.match(testByProp, /id="test-checkout"/);
  assert.match(testByProp, /Test checkout — no real purchase/);
});

test("privacy links to separate order policies and does not advertise sandbox checkout when disabled or live", async () => {
  const defaultMain = mainOf(
    await (
      await renderAstro("pages/privacy.astro", {
        fixture: {
          presentation: { enabled: false, mode: "disabled", locationKey: null },
        },
        url: "/privacy",
      })
    ).text(),
  );
  assert.match(
    defaultMain,
    /<section\b(?=[^>]*\bid="order-policies")(?=[^>]*\baria-labelledby="order-policies-title")[^>]*>/,
  );
  assert.match(defaultMain, /href="\/refunds"/);
  assert.match(defaultMain, /href="\/pickup"/);
  assert.match(defaultMain, /href="tel:\+14233682262"/);
  assert.match(defaultMain, /href="\/contact"/);
  assert.doesNotMatch(
    defaultMain,
    /test checkout|Workbench|inventory workspace/i,
  );

  const liveMain = mainOf(
    await (
      await renderAstro("pages/privacy.astro", {
        fixture: {
          presentation: {
            enabled: true,
            mode: "stripe-live",
            locationKey: "madisonville",
          },
        },
        url: "/privacy",
      })
    ).text(),
  );
  assert.match(liveMain, /id="order-policies"/);
  assert.match(liveMain, /Stripe's\s+hosted checkout page/);
  assert.doesNotMatch(
    liveMain,
    /Use Stripe's test details|pending test checkout/i,
  );
  const testMain = mainOf(
    await (
      await renderAstro("pages/privacy.astro", {
        fixture: {
          presentation: {
            enabled: true,
            mode: "stripe-test",
            locationKey: "sandbox",
          },
        },
        url: "/privacy",
      })
    ).text(),
  );
  assert.match(testMain, /In test checkout, use Stripe test details only/);
});

test("cart checkout client adapts user-facing status messages for stripe-live without leaking TEST mode text", async () => {
  const makeStorage = () => {
    const values = new Map<string, string>();
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
  };
  const liveMessages: string[] = [];
  const storage = makeStorage();
  const operationId = "10000000-0000-4000-8000-000000000001";
  const line = [{ variantKey: "soap-bar", quantity: 1 }];

  // 1. Definitive rejection -> idle
  const rejectClient = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState: (_phase, message) => liveMessages.push(message),
    mode: "stripe-live",
    async request() {
      return new Response(JSON.stringify({ error: { message: "Invalid" } }), {
        status: 400,
      });
    },
  });
  await rejectClient.start(line);

  // 2. Network uncertainty -> reload recovery -> redirect -> terminal settled/released
  let step = 0;
  const flowClient = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState: (_phase, message) => liveMessages.push(message),
    mode: "stripe-live",
    async request() {
      step++;
      if (step === 1) throw new Error("timeout");
      if (step === 2)
        return new Response(
          JSON.stringify({
            checkoutUrl: "https://checkout.stripe.com/c/pay/cs_live_fixture",
          }),
        );
      return new Response(
        JSON.stringify({
          terminal: { outcome: "settled", operationId, lines: line },
        }),
      );
    },
  });
  await flowClient.start(line);
  const reloaded = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState: (_phase, message) => liveMessages.push(message),
    mode: "stripe-live",
    async request() {
      step++;
      return new Response(
        JSON.stringify({
          checkoutUrl: "https://checkout.stripe.com/c/pay/cs_live_fixture",
        }),
      );
    },
  });
  reloaded.announceRecovery();
  await reloaded.retry();
  const settling = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState: (_phase, message) => liveMessages.push(message),
    mode: "stripe-live",
    async request() {
      return new Response(
        JSON.stringify({
          terminal: { outcome: "settled", operationId, lines: line },
        }),
      );
    },
  });
  await settling.retry();

  // 3. Blocked recovery (corrupt storage)
  const corrupt = makeStorage();
  corrupt.setItem("true-hive-checkout-pending", "{");
  const blocked = createCartCheckout({
    pendingStorage: () => corrupt,
    operationId: () => operationId,
    navigate() {},
    onState: (_phase, message) => liveMessages.push(message),
    mode: "stripe-live",
    async request() {
      return new Response("{}");
    },
  });
  blocked.announceRecovery();

  assert.ok(
    liveMessages.some((m) => /Verifying checkout with the server/.test(m)),
  );
  assert.ok(liveMessages.some((m) => /Checkout was rejected/.test(m)));
  assert.ok(liveMessages.some((m) => /Checkout outcome is unverified/.test(m)));
  assert.ok(liveMessages.some((m) => /pending checkout was recovered/.test(m)));
  assert.ok(liveMessages.some((m) => /Opening secure Stripe checkout/.test(m)));
  assert.ok(
    liveMessages.some((m) => /existing order is already settled/.test(m)),
  );
  assert.ok(liveMessages.some((m) => /Checkout recovery is blocked/.test(m)));
  for (const message of liveMessages) {
    assert.doesNotMatch(message, /TEST|no real charge/i);
  }
});

test("cart page renders bundle nudge slot, collapsible promo/referral/free-bar code form, and discount/total summary", async () => {
  const liveMain = mainOf(
    await (
      await renderAstro("pages/cart.astro", {
        fixture: {
          presentation: {
            enabled: true,
            mode: "stripe-live",
            locationKey: "madisonville",
          },
          purchasesEnabled: true,
        },
        url: "/cart",
      })
    ).text(),
  );
  assert.match(liveMain, /data-cart-bundle-nudge/);
  assert.match(liveMain, /<details[^>]*data-cart-promo/);
  assert.match(liveMain, /Promo, referral, or free-bar code/);
  assert.match(liveMain, /data-cart-promo-input/);
  assert.match(liveMain, /data-cart-promo-apply/);
  assert.match(liveMain, /data-cart-discount-row/);
  assert.match(liveMain, /data-cart-discount/);
  assert.match(liveMain, /data-cart-total-row/);
  assert.match(liveMain, /data-cart-total/);
  assert.match(liveMain, /data-default-label="Proceed to checkout"/);
});

test("cart checkout client freezes and forwards optional promo or voucher codes without altering plain checkouts", async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const bodies: string[] = [];
  const operationId = "10000000-0000-4000-8000-000000000099";
  const checkout = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState() {},
    mode: "stripe-live",
    async request(body) {
      bodies.push(body);
      if (bodies.length === 1) throw new Error("network timeout");
      return new Response(
        JSON.stringify({
          checkoutUrl: "https://checkout.stripe.com/c/pay/cs_live_promo",
        }),
      );
    },
  });
  await checkout.start([{ variantKey: "soap-bar", quantity: 1 }], {
    promoCode: "FIRST25",
  });
  assert.equal(checkout.phase, "uncertain");
  assert.deepEqual(JSON.parse(bodies[0]!), {
    operationId,
    lines: [{ variantKey: "soap-bar", quantity: 1 }],
    promoCode: "FIRST25",
  });

  // Reloading recovery preserves the exact promoCode on retry.
  const reloaded = createCartCheckout({
    pendingStorage: () => storage,
    operationId: () => operationId,
    navigate() {},
    onState() {},
    mode: "stripe-live",
    async request(body) {
      bodies.push(body);
      return new Response(
        JSON.stringify({
          checkoutUrl: "https://checkout.stripe.com/c/pay/cs_live_promo",
        }),
      );
    },
  });
  await reloaded.retry();
  assert.equal(reloaded.phase, "redirecting");
  assert.equal(bodies[1], bodies[0]);
});
