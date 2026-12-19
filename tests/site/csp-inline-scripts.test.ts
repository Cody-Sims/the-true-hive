import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { render } from "./barcode-test-helper.ts";
import { createAstroLoader, root } from "./helpers/astro-pages.ts";

/*
 * The CSP is `script-src 'self' 'nonce-...'`: an executable inline <script>
 * without the request nonce is blocked. Bundled module scripts are fine as
 * long as the bundler never inlines them (assetsInlineLimit: 0), because a
 * small inlined bundle carries no nonce.
 */
const NONCE = "n";
const INERT_TYPES = /type\s*=\s*["']?(application\/(ld\+)?json|importmap)/i;

function executableInline(html: string) {
  return [...html.matchAll(/<script\b([^>]*)>/gi)]
    .map((match) => match[1] ?? "")
    .filter((attributes) => !/\bsrc\s*=/.test(attributes))
    .filter((attributes) => !INERT_TYPES.test(attributes));
}

async function astroFiles(dir: URL): Promise<URL[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? astroFiles(new URL(`${entry.name}/`, dir))
        : entry.name.endsWith(".astro")
          ? [new URL(entry.name, dir)]
          : [],
    ),
  );
  return nested.flat();
}

test("astro.config.mjs never lets Vite inline bundled client scripts", async () => {
  const config = await readFile(new URL("astro.config.mjs", root), "utf8");
  assert.match(config, /assetsInlineLimit:\s*0\b/);
});

test("every is:inline executable script in src declares the request nonce", async () => {
  const offenders: string[] = [];
  for (const dir of ["components", "layouts", "pages"]) {
    for (const file of await astroFiles(new URL(`src/${dir}/`, root))) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/<script\b([^>]*)>/g)) {
        const attributes = match[1] ?? "";
        if (!/\bis:inline\b/.test(attributes)) continue;
        if (/\bsrc\s*=/.test(attributes) || INERT_TYPES.test(attributes))
          continue;
        if (!/\bnonce\s*=\s*\{Astro\.locals\.nonce\}/.test(attributes))
          offenders.push(file.pathname.replace(root.pathname, ""));
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test("kit components emit no executable inline script without the nonce", async () => {
  const locals = { nonce: NONCE };
  const renders = await Promise.all([
    render(
      "src/components/admin/FilterBar.astro",
      {
        action: "/x",
        fields: [{ name: "q", label: "Search" }],
        chips: [{ label: "All", href: "/x" }],
      },
      { locals },
    ),
    render(
      "src/components/admin/DataTable.astro",
      { caption: "Rows" },
      { locals },
    ),
    render(
      "src/components/admin/StatusBadge.astro",
      { tone: "ok", label: "Ok" },
      { locals },
    ),
    render(
      "src/components/admin/Notice.astro",
      { tone: "bad", title: "Bad" },
      { locals },
    ),
    render(
      "src/components/admin/Button.astro",
      { variant: "primary" },
      { locals },
    ),
    render(
      "src/components/admin/Field.astro",
      { id: "f", label: "Field" },
      { locals },
    ),
    render(
      "src/components/admin/ReadState.astro",
      { unavailable: true },
      { locals },
    ),
    render(
      "src/components/admin/LedgerRow.astro",
      { title: "t", delta: 1, at: "2026-12-18T12:00:00Z" },
      { locals },
    ),
    render(
      "src/components/admin/OrderStatusBadge.astro",
      { state: "paid" },
      { locals },
    ),
    render(
      "src/components/admin/RelatedRecords.astro",
      { items: [{ label: "a", value: "b" }] },
      { locals },
    ),
  ]);
  for (const html of renders)
    for (const attributes of executableInline(html))
      assert.match(
        attributes,
        new RegExp(`nonce="${NONCE}"`),
        html.slice(0, 80),
      );
});

/* Container renders with a stub pool: pages show their empty/unavailable states, which still run the layout. */
const NOT_RENDERABLE = new Set([
  // The product editor family does not compile in the container loader (TypeScript strip-mode syntax error).
  "/inventory/products",
  "/inventory/products/new",
  "/inventory/products/k1",
]);

test("every renderable /inventory route emits only nonce-bearing inline scripts", async () => {
  const loader = createAstroLoader({
    "/server/admin/pool.ts":
      "export const getAdminPool = () => ({ query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) });",
    "/server/commerce/reconcile-scheduler.ts":
      "export async function countOrderAlerts() { return 0; }",
  });
  const pageDir = new URL("src/pages/inventory/", root);
  const rendered: string[] = [];
  const failed: string[] = [];
  for (const file of await astroFiles(pageDir)) {
    const relative = file.pathname.slice(root.pathname.length);
    const url = `/${relative
      .replace("src/pages/", "")
      .replace(/\/index\.astro$/, "")
      .replace(/\.astro$/, "")
      .replace("[key]", "k1")
      .replace("[id]", "a1b2c3d4-0000-4000-8000-000000000001")}`;
    try {
      const response = await loader.render(await loader.load(relative), url);
      const html = await response.text();
      rendered.push(url);
      for (const attributes of executableInline(html))
        assert.match(
          attributes,
          new RegExp(`nonce="${NONCE}"`),
          `${url}: <script${attributes}>`,
        );
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      failed.push(url);
    }
  }
  assert.deepEqual(
    failed.filter((url) => !NOT_RENDERABLE.has(url)),
    [],
    "only the documented routes may fail to render",
  );
  assert.ok(rendered.length >= 15, `rendered ${rendered.length} routes`);
  for (const url of [
    "/inventory/history",
    "/inventory/orders",
    "/inventory/locations",
    "/inventory/pickups",
    "/inventory/supplies",
    "/inventory/sales/samples",
    "/inventory/growth/cards",
    "/inventory/batches",
    "/inventory/login",
  ])
    assert.ok(rendered.includes(url), `${url} rendered`);
});
