import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "es-module-lexer";

const root = new URL("../../", import.meta.url);
const origin = "https://shop.example.invalid";
const inventoryOrigin = "https://inventory.example.invalid";
type Middleware = {
  onRequest: (
    context: { request: Request; url: URL; locals: Record<string, unknown> },
    next: () => Promise<Response>,
  ) => Promise<Response>;
};
let loaded: Promise<Middleware> | undefined;

// Compiles the real middleware with its server collaborators stubbed out.
function middleware() {
  loaded ??= (async () => {
    let code = stripTypeScriptTypes(
      (await readFile(new URL("src/middleware.ts", root), "utf8")).replaceAll(
        "import.meta.env.PROD",
        "true",
      ),
      { mode: "transform" },
    );
    const inline = (source: string) =>
      `data:text/javascript,${encodeURIComponent(source)}`;
    const replacements: Record<string, string> = {
      "astro:middleware": inline(
        "export const defineMiddleware = handler => handler;",
      ),
      "./server/admin/config.ts": inline(
        `export const readAdminConfig = () => ({ origin: process.env.HIVE_HOSTING_ENV === "uat" ? "https://uat.thetruehive.com" : ${JSON.stringify(inventoryOrigin)}, projectId: "hive-test" });`,
      ),
      "./server/apphosting.ts": new URL("src/server/apphosting.ts", root).href,
      "./server/auth/runtime.ts": inline(
        "export const getAdminBoundary = () => ({hasAuthenticatedSession: async request => request.headers.get('cookie') === '__Host-hive-admin=verified-fixture', gate: async () => ({cookies: [], response: null})});",
      ),
      "./server/auth/http.ts": new URL("src/server/auth/http.ts", root).href,
      "./server/uat-access.ts": new URL("src/server/uat-access.ts", root).href,
      "../scripts/private-studio.mjs": new URL(
        "scripts/private-studio.mjs",
        root,
      ).href,
    };
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier || !replacements[item.specifier]) continue;
      code =
        code.slice(0, item.start) +
        replacements[item.specifier] +
        code.slice(item.end);
    }
    return import(inline(code)) as Promise<Middleware>;
  })();
  return loaded;
}

async function headers(path: string) {
  const url = new URL(path, origin);
  const response = await (
    await middleware()
  ).onRequest(
    { request: new Request(url), url, locals: {} },
    async () =>
      new Response("<!doctype html>", {
        headers: { "content-type": "text/html" },
      }),
  );
  return response.headers;
}

test("order lookup pages are private, uncached, unindexed and send no referrer, like the checkout return page", async () => {
  for (const path of ["/orders", "/orders/", "/checkout/return"]) {
    const found = await headers(path);
    assert.equal(found.get("cache-control"), "private, no-store", path);
    assert.match(found.get("vary") ?? "", /Cookie/, path);
    assert.equal(found.get("x-robots-tag"), "noindex, nofollow", path);
    assert.equal(found.get("referrer-policy"), "no-referrer", path);
  }
});

test("other public pages keep the ordinary indexable headers", async () => {
  for (const path of ["/contact", "/cart"]) {
    const found = await headers(path);
    assert.equal(found.get("x-robots-tag"), null, path);
    assert.notEqual(found.get("referrer-policy"), "no-referrer", path);
  }
});

test("the signed-out UAT gate stops catalog reads before rendering and disables caching and indexing", async () => {
  const uatSettings = {
    HIVE_HOSTING_ENV: "uat",
    APP_HOSTING_UPSTREAM_HOST: "uat-fixture.us-central1.run.app",
    UAT_TESTER_GATE: "f".repeat(64),
  };
  const previous = Object.keys(uatSettings).map(
    (key) => [key, process.env[key]] as const,
  );
  Object.assign(process.env, uatSettings);
  try {
    const handler = await middleware();
    const denied = (path: string) => {
      const url = new URL(path, "https://uat.thetruehive.com");
      return handler.onRequest(
        {
          request: new Request(url, { headers: { Host: url.host } }),
          url,
          locals: {},
        },
        async () => assert.fail("signed-out UAT request reached the app"),
      );
    };
    const response = await denied("/api/catalog");
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
    const redirect = await denied("/checkout/return?session=synthetic");
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.get("location"), "/uat-access");
    assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
    const signIn = await denied("/uat-access");
    assert.equal(signIn.status, 401);
    assert.equal(signIn.headers.get("referrer-policy"), "same-origin");
    const admitted = async (path: string, cookie?: string) => {
      const url = new URL(path, "https://uat.thetruehive.com");
      const headers = new Headers({ host: url.host });
      if (cookie) headers.set("cookie", cookie);
      return handler.onRequest(
        { request: new Request(url, { headers }), url, locals: {} },
        async () => new Response("rendered"),
      );
    };
    const inventoryLogin = await admitted("/inventory/login");
    assert.equal(inventoryLogin.status, 200);
    assert.equal(inventoryLogin.headers.get("referrer-policy"), "same-origin");
    assert.equal(
      inventoryLogin.headers.get("x-robots-tag"),
      "noindex, nofollow",
    );
    const storefront = await admitted(
      "/goods",
      "__Host-hive-admin=verified-fixture",
    );
    assert.equal(await storefront.text(), "rendered");
    assert.equal(storefront.headers.get("cache-control"), "private, no-store");
    assert.equal(storefront.headers.get("x-robots-tag"), "noindex, nofollow");
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
