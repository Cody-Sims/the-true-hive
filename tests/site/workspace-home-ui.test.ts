import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";

interface Mock {
  home: unknown;
  throws?: boolean;
}
const g = globalThis as { __homeMock?: Mock };
const collectedCss: string[] = [];
async function moduleUrl(
  file: URL,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    const inline = (code: string) =>
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    if (file.pathname.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (file.pathname.endsWith("/server/inventory/home.ts")) {
      const real = stripTypeScriptTypes(await readFile(file, "utf8"), {
        mode: "transform",
      });
      const [imports] = parse(real);
      // Keep the real homeIsUnavailable, replace only the database read.
      let code = real;
      for (const item of [...imports].reverse()) {
        if (!item.specifier) continue;
        const resolved = item.specifier.startsWith(".")
          ? await moduleUrl(new URL(item.specifier, file), cache)
          : import.meta.resolve(item.specifier);
        code = code.slice(0, item.start) + resolved + code.slice(item.end);
      }
      return inline(
        code.replace(
          "export async function getOperatorHome(",
          "async function realGetOperatorHome(",
        ) +
          `\nexport async function getOperatorHome() {
  if (globalThis.__homeMock.throws) throw new Error("offline");
  return globalThis.__homeMock.home;
}\nvoid realGetOperatorHome;`,
      );
    }
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      });
      collectedCss.push(...compiled.css);
      code = compiled.code;
    } else {
      code = stripTypeScriptTypes(source, { mode: "transform" });
    }
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.startsWith(".")
          ? await moduleUrl(new URL(item.specifier, file), cache)
          : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  cache.set(file.href, pending);
  return pending;
}
const homePage = (
  await import(
    await moduleUrl(new URL("src/pages/inventory/index.astro", root))
  )
).default;

async function render(authorized = true) {
  const container = await AstroContainer.create();
  return container.renderToResponse(homePage, {
    request: new Request(new URL("/inventory", origin)),
    locals: authorized
      ? {
          nonce: "n",
          admin: { uid: "uid", actorId: "actor" },
          csrfToken: "csrf",
        }
      : { nonce: "n" },
  });
}

const ready = <T>(data: T) => ({ status: "ready" as const, data });
const down = { status: "unavailable" as const };
const sample = (over: Record<string, unknown> = {}) => ({
  generatedAt: "2026-12-18T17:00:00.000Z",
  today: "2026-12-18",
  orders: ready({ needsAttention: 2 }),
  supplies: ready({ active: 9, out: 1, low: 3 }),
  curing: ready({
    batches: 4,
    units: 40,
    ready: 1,
    undated: 1,
    nextReadyDate: "2026-12-30",
  }),
  pickups: ready({
    needsAttention: 0,
    needsAppointment: 2,
    scheduled: 5,
    nextAppointmentAt: "2026-12-19T15:00:00.000Z",
  }),
  activity: ready([
    {
      kind: "product",
      id: "p1",
      at: "2026-12-18T16:00:00.000Z",
      type: "order_pickup",
      subject: "The True Soap",
      detail: "4 oz Bar",
      delta: -1,
    },
    {
      kind: "supply",
      id: "s1",
      at: "2026-12-18T15:00:00.000Z",
      type: "restock",
      subject: "Coconut Oil",
      detail: null,
      delta: 1_000_000,
    },
  ]),
  ...over,
});
const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("operator home needs an admin and renders one h1 with a tile per area linking to filtered pages", async () => {
  g.__homeMock = { home: sample() };
  assert.equal((await render(false)).status, 403);
  const response = await render();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal(html.match(/<h1[ >]/g)?.length, 1);
  for (const id of ["orders", "supplies", "curing", "pickups"])
    assert.match(html, new RegExp(`data-home-tile="${id}"`));
  for (const href of [
    "/inventory/orders?state=attention",
    "/inventory/supplies?status=out",
    "/inventory/supplies?status=low",
    "/inventory/batches#curing-queue",
    "/inventory/pickups?status=needs-appointment",
    "/inventory/pickups?status=scheduled",
  ])
    assert.ok(html.includes(`href="${href}"`), href);
  const flat = text(html);
  assert.match(flat, /Orders needing attention\s+Disputes[^0-9]*2/);
  assert.match(flat, /Ready to release[^0-9]*1/);
  assert.match(flat, /Still curing\s+Next ready Dec 30\s+2\b/);
  assert.match(flat, /No ready date set[^0-9]*1/);
  assert.match(flat, /of 9 active supplies/);
  assert.match(flat, /Order pickup\s+The True Soap, 4 oz Bar\s+\u22121 unit/);
  assert.match(flat, /Coconut Oil\s+\+/);
  assert.equal(
    (html.match(/<a[^>]*href="\/inventory\/products"/g) ?? []).length >= 1,
    true,
    "Products stays one of the six primary links",
  );
  assert.match(
    html,
    /<body[^>]*class="[^"]*inventory-themed/,
    "/inventory gets the inventory theme (the h1 font token lives there)",
  );
  for (const [, attrs] of html.matchAll(/<script\b([^>]*)>/g)) {
    if (/type="application\/json"/.test(attrs!) || /\bsrc=/.test(attrs!))
      continue;
    assert.match(attrs!, /nonce="n"/, `inline script ${attrs}`);
  }
});

test("an unreadable section is shown as unknown, never as zero", async () => {
  g.__homeMock = { home: sample({ orders: down, activity: down }) };
  const html = await (await render()).text();
  const orders = /data-home-tile="orders"[\s\S]*?<\/section>/.exec(html)![0];
  assert.match(orders, /data-home-state="unavailable"/);
  assert.match(orders, /unknown, not zero/);
  assert.doesNotMatch(orders, /<strong class="inventory-home-row-value">/);
  assert.match(html, /Recent activity is unavailable/);
  const supplies = /data-home-tile="supplies"[\s\S]*?<\/section>/.exec(
    html,
  )![0];
  assert.match(supplies, /data-home-state="ready"/);
});

test("zero counts are real zeros and an empty history says so", async () => {
  g.__homeMock = {
    home: sample({
      orders: ready({ needsAttention: 0 }),
      curing: ready({
        batches: 0,
        units: 0,
        ready: 0,
        undated: 0,
        nextReadyDate: null,
      }),
      activity: ready([]),
    }),
  };
  const html = await (await render()).text();
  assert.match(text(html), /All clear/);
  assert.match(text(html), /Nothing curing/);
  assert.match(text(html), /No stock changes recorded yet\./);
});

test("the home falls back to the Products redirect only when nothing can be read", async () => {
  g.__homeMock = {
    home: sample({
      orders: down,
      supplies: down,
      curing: down,
      pickups: down,
      activity: down,
    }),
  };
  const response = await render();
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/inventory/products");
  g.__homeMock = { home: null, throws: true };
  const thrown = await render();
  assert.equal(thrown.status, 302);
  assert.equal(thrown.headers.get("location"), "/inventory/products");
});

const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
domTest(
  "operator home has no horizontal overflow or axe violations from 320px to desktop",
  async () => {
    const { chromium } = await import("@playwright/test");
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    g.__homeMock = { home: sample({ pickups: down }) };
    const sheets = await Promise.all(
      [
        "admin",
        "hive-type",
        "inventory-tokens",
        "inventory-theme",
        "inventory-controls",
        "inventory-primitives",
        "inventory-shell",
        "inventory-pages",
        "inventory-home",
      ].map((name) =>
        readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
      ),
    );
    const html = (await (await render()).text())
      .replace(
        "</head>",
        `<style>${sheets.join("\n")}${collectedCss.join("\n")}</style></head>`,
      )
      .replace(/<script type="module"[^>]*><\/script>/g, "");
    const browser = await chromium.launch();
    try {
      for (const width of [320, 390, 820, 1280]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
        });
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load" });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
          `no horizontal overflow at ${width}px`,
        );
        const small = await page
          .locator("[data-home-row], .inventory-home-activity-head a")
          .evaluateAll(
            (nodes) =>
              nodes.filter((n) => n.getBoundingClientRect().height < 44).length,
          );
        assert.equal(small, 0, `targets are at least 44px at ${width}px`);
        const title = await page.locator("main h1").evaluate((el) => {
          const css = getComputedStyle(el);
          return [parseFloat(css.fontSize), Number(css.fontWeight)];
        });
        assert.ok(
          title[0]! >= 28 && title[1]! >= 700,
          `home title uses the shared page-title style at ${width}px: ${title}`,
        );
        const axe = await new AxeBuilder({ page }).include("main").analyze();
        assert.deepEqual(
          axe.violations.map((x) => `${x.id}: ${x.help}`),
          [],
          `axe at ${width}px`,
        );
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
);
