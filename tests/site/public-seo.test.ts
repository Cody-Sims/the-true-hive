import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "../../src/server/config.ts";
import { canonicalPublicPath, sitemapPaths } from "../../src/server/seo.ts";

test("the indexing switch cannot publish a UAT or preview catalog", () => {
  const requested = { CATALOG_SOURCE: "database", SITE_INDEXABLE: "true" };
  assert.equal(
    readConfig({ ...requested, SITE_URL: "https://thetruehive.com" }).indexable,
    true,
  );
  assert.equal(
    readConfig({
      ...requested,
      SITE_URL: "https://uat.thetruehive.com",
      HIVE_HOSTING_ENV: "uat",
    }).indexable,
    false,
  );
  assert.equal(
    readConfig({
      ...requested,
      SITE_URL: "https://preview.example.invalid",
    }).indexable,
    false,
  );
});

test("sitemap entries use the same canonical URLs as the storefront", () => {
  const paths = sitemapPaths(["public-soap", "public-soap", "not/a-slug"]);
  assert.deepEqual(paths, [
    "/",
    "/goods",
    "/about",
    "/services",
    "/contact",
    "/privacy",
    "/refunds",
    "/pickup",
    "/accessibility",
    "/goods/public-soap",
  ]);
  for (const path of paths) {
    assert.equal(
      canonicalPublicPath(new URL(path, "https://thetruehive.com")),
      path,
    );
  }
  for (const [path, canonical] of [
    ["/goods/public-soap/?variant=round", "/goods/public-soap"],
    ["/goods?view=in-stock", "/goods"],
    ["/goods?q=soap", null],
    ["/inventory/login", null],
    ["/cart", null],
    ["/checkout/return", null],
    ["/feedback?s=sample", null],
  ] as const) {
    assert.equal(
      canonicalPublicPath(new URL(path, "https://thetruehive.com")),
      canonical,
      path,
    );
  }
});
