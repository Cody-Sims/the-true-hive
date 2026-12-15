import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import {
  adjustAdminStock,
  createAdminLocation,
  createAdminProduct,
  createAdminProductLine,
  deleteAdminProductLine,
  getAdminProduct,
  getAdminProductLine,
  listAdminHistory,
  listAdminProducts,
  updateAdminLocation,
  updateAdminProduct,
  updateAdminProductLine,
} from "../../src/server/admin/catalog.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import { adminRoute, readAdminQuery } from "../../src/server/admin/http.ts";
import type { APIContext } from "astro";
import * as products from "../../src/pages/api/admin/products/index.ts";
import * as productRoute from "../../src/pages/api/admin/products/[key].ts";
import * as linesRoute from "../../src/pages/api/admin/lines/index.ts";
import * as lineRoute from "../../src/pages/api/admin/lines/[key].ts";
import * as locations from "../../src/pages/api/admin/locations/index.ts";
import * as locationRoute from "../../src/pages/api/admin/locations/[key].ts";
import * as adjustments from "../../src/pages/api/admin/adjustments.ts";
import * as history from "../../src/pages/api/admin/history.ts";

const pool = {
  connect() {
    throw new Error("Invalid input reached the database.");
  },
  query() {
    throw new Error("Invalid input reached the database.");
  },
} as unknown as Pool;
const operationId = "078c36d4-8ad1-4638-956f-90ce38d60952";
const actor = "operator:test";
const product = {
  key: "soap",
  slug: "soap",
  title: "Soap",
  summary: "Test soap",
  category: "soap",
  imageKey: "soap",
  kind: "draft",
  details: [],
};
const variant = {
  key: "bar",
  sku: "BAR",
  label: "Bar",
  priceMinor: null,
  currency: "USD",
  active: true,
};
const input = { operationId, product, variants: [variant] };
const invalid = (error: unknown) =>
  error instanceof AdminError && error.status === 400;

test("valid ordered plain-text ingredients reach persistence while invalid lists fail before database work", async () => {
  let reached = false;
  const sentinel = {
    connect() {
      reached = true;
      throw new Error("Intent validated");
    },
  } as unknown as Pool;
  await assert.rejects(
    createAdminProduct(
      sentinel,
      {
        ...input,
        product: {
          ...product,
          ingredients: ["First", "<b>Text, not markup</b>"],
        },
      },
      actor,
    ),
  );
  assert.equal(reached, true);
  for (const ingredients of [
    null,
    "First",
    [1],
    [""],
    [" "],
    ["x".repeat(201)],
    Array(41).fill("x"),
    ["line\nbreak"],
    ["\0"],
    ["\ud800"],
  ]) {
    await assert.rejects(
      createAdminProduct(
        pool,
        { ...input, product: { ...product, ingredients } },
        actor,
      ),
      invalid,
    );
  }
});

test("untrusted product content, incomplete edits and identities fail validation before any database work", async () => {
  for (const changed of [
    { operationId: "bad" },
    { product: { ...product, key: "bad/key" } },
    { product: { ...product, title: " " } },
    { product: { ...product, title: "\ud800" } },
    { product: { ...product, summary: "x".repeat(1001) } },
    { product: { ...product, details: [42] } },
    { product: { ...product, category: "unknown" } },
    { product: { ...product, published: true } },
    { variants: [{ ...variant, priceMinor: 0 }] },
    { variants: [{ ...variant, currency: "EUR" }] },
    { variants: [{ ...variant, active: "true" }] },
    { variants: [variant, variant] },
    { variants: [{ ...variant, onHand: 50 }] },
  ])
    await assert.rejects(
      createAdminProduct(pool, { ...input, ...changed }, actor),
      invalid,
    );
  await assert.rejects(
    createAdminProduct(pool, input, "admin@example.com"),
    invalid,
  );
  await assert.rejects(
    updateAdminProduct(
      pool,
      "soap",
      { ...input, action: "save", expectedRevision: 0 },
      actor,
    ),
    invalid,
  );
  await assert.rejects(
    updateAdminProduct(
      pool,
      "soap",
      {
        ...input,
        action: "save",
        expectedRevision: 1,
        product: { title: "Only title" },
      },
      actor,
    ),
    invalid,
  );
  await assert.rejects(
    updateAdminProduct(
      pool,
      "soap",
      { operationId, action: "delete", expectedRevision: 1 },
      actor,
    ),
    invalid,
  );
  await assert.rejects(getAdminProduct(pool, "bad/key"), invalid);
});

test("location eligibility is explicit and bounded; adjustment revision is required even though legacy service permits omission", async () => {
  for (const location of [
    { key: "room", name: "" },
    { key: "room", name: "Test", pickupEnabled: "yes" },
    { key: "room", name: "Test", publicLabel: "x".repeat(161) },
  ])
    await assert.rejects(
      createAdminLocation(pool, { operationId, location }, actor),
      invalid,
    );
  await assert.rejects(
    updateAdminLocation(
      pool,
      "room",
      {
        operationId,
        expectedRevision: 1,
        location: { name: "Test", active: true },
      },
      actor,
    ),
    invalid,
  );
  for (const changed of [
    { expectedRevision: undefined },
    { delta: 0 },
    { reason: " " },
    { reason: "\ud800" },
  ])
    await assert.rejects(
      adjustAdminStock(
        pool,
        {
          operationId,
          variantKey: "bar",
          locationKey: "room",
          delta: 1,
          reason: "Test",
          expectedRevision: 1,
          ...changed,
        },
        actor,
      ),
      invalid,
    );
});

test("paging and movement filters are bounded, typed and cannot become arbitrary SQL or wildcards", async () => {
  for (const query of [
    { limit: 0 },
    { limit: 101 },
    { limit: null },
    { limit: "25" },
    { offset: 1000001 },
    { offset: 0.5 },
    { offset: null },
    { search: "x".repeat(161) },
    { actorId: "someone" },
  ])
    await assert.rejects(listAdminProducts(pool, query), invalid);
  for (const query of [
    { variantKey: "bad/key" },
    { locationKey: "" },
    { limit: 101 },
    { search: "not a movement filter" },
  ])
    await assert.rejects(listAdminHistory(pool, query), invalid);
});

test("private route adapters deny absent trusted admin before touching handlers or runtime configuration", async () => {
  let accessed = false;
  const route = adminRoute(async () => {
    accessed = true;
    return { secret: "must not be disclosed" };
  }, true);
  for (const handler of [
    route,
    products.GET,
    products.POST,
    productRoute.GET,
    productRoute.PUT,
    linesRoute.GET,
    linesRoute.POST,
    lineRoute.GET,
    lineRoute.PUT,
    lineRoute.DELETE,
    locations.GET,
    locations.POST,
    locationRoute.PUT,
    adjustments.POST,
    history.GET,
  ]) {
    const response = await handler({
      locals: {},
      request: new Request("http://127.0.0.1/api/admin/products", {
        method: "POST",
        body: "{}",
      }),
    } as APIContext);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.deepEqual(await response.json(), {
      error: {
        code: "UNAUTHORIZED",
        message: "Administrator authentication is required.",
      },
    });
  }
  assert.equal(accessed, false);
});

test("HTTP query adaptation rejects ambiguous/unsupported parameters instead of silently dropping them", () => {
  const allowed = ["limit", "offset", "search"];
  assert.deepEqual(
    readAdminQuery(
      new URL("http://localhost/?limit=25&offset=0&search=Test"),
      allowed,
    ),
    { limit: 25, offset: 0, search: "Test" },
  );
  for (const query of [
    "limit=25&limit=10",
    "limit=1e2",
    "offset=-1",
    "actorId=forged",
    "limit=101",
    "offset=1000001",
  ]) {
    assert.throws(
      () => readAdminQuery(new URL(`http://localhost/?${query}`), allowed),
      invalid,
    );
  }
});

test("database outages never expose SQL, role or connection exceptions through private reads", async () => {
  const unavailablePool = {
    query() {
      throw new Error(
        "SQL SELECT private_table failed for private_role at postgresql://fake-user:fake-password@localhost/db",
      );
    },
  } as unknown as Pool;
  await assert.rejects(
    getAdminProduct(unavailablePool, "soap"),
    (error: unknown) => {
      assert(error instanceof AdminError);
      assert.equal(error.status, 503);
      assert.equal(error.code, "ADMIN_UNAVAILABLE");
      assert.equal(
        error.message,
        "Inventory administration is temporarily unavailable.",
      );
      return true;
    },
  );
});

test("invalid product lineKey, scentLabel, and merchandising fail validation before any database work", async () => {
  for (const overrides of [
    { lineKey: "Bad/Line" },
    { lineKey: 123 },
    { scentLabel: "x".repeat(121) },
    { scentLabel: "line\nbreak" },
    { merchandising: [] },
    { merchandising: { unknown: "nope" } },
    { merchandising: { badge: "" } },
    { merchandising: { badge: "x".repeat(81) } },
    { merchandising: { hook: "x".repeat(301) } },
    { merchandising: { story: "x".repeat(2001) } },
    { merchandising: { notes: Array(11).fill("Note") } },
    { merchandising: { notes: [""] } },
    { merchandising: { scores: [50, 60] } },
    { merchandising: { scores: [50, 101, 60] } },
    { merchandising: { scores: [50, 60.5, 70] } },
  ]) {
    await assert.rejects(
      createAdminProduct(
        pool,
        { ...input, product: { ...product, ...overrides } },
        actor,
      ),
      invalid,
    );
  }
});

test("invalid product_lines mutations and lookups fail validation before any database work", async () => {
  const validLine = {
    key: "the-true-soap",
    slug: "the-true-soap",
    title: "The True Soap",
    baseSummary: "Distilled water base",
    baseDescription: "Beeswax base",
    category: "soap",
    displayOrder: 1,
    active: true,
    published: false,
  };
  for (const overrides of [
    { key: "BadKey" },
    { slug: "bad/slug" },
    { title: "   " },
    { category: "lotion" },
    { displayOrder: -1 },
    { active: "yes" },
    { published: "no" },
    { baseSummary: "x".repeat(501) },
    { baseDescription: "x".repeat(4001) },
    { baseRecipeTemplate: [] },
    { baseRecipeTemplate: { unknownField: 1 } },
    { baseRecipeTemplate: { yieldBarsPerLoaf: 0 } },
    { baseRecipeTemplate: { standardBarOz: -1 } },
    {
      baseRecipeTemplate: {
        ingredients: [{ supplyKey: "oil", quantity: 0, unit: "oz" }],
      },
    },
    {
      baseRecipeTemplate: {
        ingredients: [{ supplyKey: "oil", quantity: 4, unit: "lb" }],
      },
    },
    {
      baseRecipeTemplate: {
        ingredients: [
          { supplyKey: "oil", quantity: 4, unit: "oz" },
          { supplyKey: "oil", quantity: 2, unit: "oz" },
        ],
      },
    },
  ]) {
    await assert.rejects(
      createAdminProductLine(
        pool,
        { operationId, line: { ...validLine, ...overrides } },
        actor,
      ),
      invalid,
    );
  }
  await assert.rejects(
    updateAdminProductLine(
      pool,
      "the-true-soap",
      {
        operationId,
        expectedRevision: 1,
        line: { ...validLine, key: "different-key" },
      },
      actor,
    ),
    invalid,
  );
  await assert.rejects(
    deleteAdminProductLine(
      pool,
      "the-true-soap",
      { operationId, expectedRevision: 0 },
      actor,
    ),
    invalid,
  );
  await assert.rejects(getAdminProductLine(pool, "Bad/Key"), invalid);
});
