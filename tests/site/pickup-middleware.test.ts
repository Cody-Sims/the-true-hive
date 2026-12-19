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
        `export const readAdminConfig = () => (${JSON.stringify({ origin: inventoryOrigin, projectId: "hive-test" })});`,
      ),
      "./server/apphosting.ts": new URL("src/server/apphosting.ts", root).href,
      "./server/auth/runtime.ts": inline(
        "export const getAdminBoundary = () => ({gate: async () => ({cookies: [], response: null})});",
      ),
      "./server/auth/http.ts": new URL("src/server/auth/http.ts", root).href,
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
