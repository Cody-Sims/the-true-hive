import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser } from "@playwright/test";
import { adminCheckoutCopy } from "../../src/domain/storefront.ts";

const root = new URL("../../", import.meta.url);
const styles = new Map<string, string>();

async function moduleUrl(file: URL): Promise<string> {
  const source = await readFile(file, "utf8");
  const compiled = file.pathname.endsWith(".astro")
    ? transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      })
    : null;
  if (compiled) styles.set(file.href, compiled.css.join("\n"));
  let code =
    compiled?.code ?? stripTypeScriptTypes(source, { mode: "transform" });
  for (const item of [...parse(code)[0]].reverse()) {
    if (!item.specifier) continue;
    const resolved = item.specifier.endsWith(".css")
      ? "data:text/javascript,export default {}"
      : item.specifier.startsWith(".")
        ? await moduleUrl(new URL(item.specifier, file))
        : import.meta.resolve(item.specifier);
    code = code.slice(0, item.start) + resolved + code.slice(item.end);
  }
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

async function render(name: string, props: Record<string, unknown>) {
  const component = await import(
    await moduleUrl(new URL(`src/components/admin/${name}.astro`, root))
  );
  return (await AstroContainer.create()).renderToString(component.default, {
    props,
    locals: { nonce: "shell-test" },
  });
}

const links = (html: string) =>
  [...html.matchAll(/<a\b[^>]*>/g)].map((match) => match[0]);

test("WorkspaceTabs wrappers share one tab bar with the final labels and aria-current", async () => {
  const orders = await render("OrderWorkspaceNav", { current: "stand" });
  assert.match(orders, /class="workspace-tabs"[^>]*data-workspace-tabs/);
  assert.match(
    orders,
    /<nav[^>]*class="segmented-nav"[^>]*aria-label="Order workspaces"/,
  );
  const labels = [...orders.matchAll(/<a[^>]*>\s*([^<]+?)\s*<\/a>/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(labels, [
    "Online orders",
    "Pickups",
    "Stand sales",
    "Samples",
    "Growth",
  ]);
  assert.equal(
    links(orders).filter((tag) => tag.includes('aria-current="page"')).length,
    1,
  );
  assert.match(orders, /href="\/inventory\/sales"[^>]*aria-current="page"/);

  const store = await render("StoreWorkspaceNav", { current: "cards" });
  assert.match(store, /data-card-page-controls/);
  assert.match(store, />\s*QR cards\s*</);
  assert.match(store, />\s*Locations &amp; pickup\s*</);

  const history = await render("HistoryNav", { current: "supplies" });
  assert.match(
    history,
    /href="\/inventory\/supplies\/history"[^>]*aria-current="page"[^>]*>\s*Supplies\s*</,
  );
  assert.doesNotMatch(history, /href="\/inventory\/history"[^>]*aria-current/);
});

test("AdminPageHeader renders crumbs instead of the static eyebrow", async () => {
  const html = await render("AdminPageHeader", {
    title: "Online orders",
    crumbs: [
      { label: "Orders", href: "/inventory/orders" },
      { label: "Online orders" },
    ],
  });
  assert.doesNotMatch(html, /Private inventory/);
  assert.match(
    html,
    /<nav[^>]*class="admin-crumbs[^"]*"[^>]*aria-label="Breadcrumb"/,
  );
  assert.match(html, /<a href="\/inventory\/orders"[^>]*>Orders<\/a>/);
  assert.match(
    html,
    /<span aria-current="page"[^>]*>\s*Online orders\s*<\/span>/,
  );
  const bare = await render("AdminPageHeader", { title: "Plain" });
  assert.doesNotMatch(bare, /admin-crumbs/);
});

test("Pagination shows Page X of Y, ranges, rel links and recovers from an out-of-range offset", async () => {
  const middle = await render("Pagination", {
    path: "/inventory/orders",
    offset: 20,
    total: 41,
    filters: { state: "paid", q: "" },
  });
  assert.match(middle, /Page 2 of 3/);
  assert.match(middle, /21–40 of 41/);
  assert.match(
    middle,
    /href="\/inventory\/orders\?offset=0&amp;state=paid"[^>]*rel="prev"/,
  );
  assert.match(
    middle,
    /href="\/inventory\/orders\?offset=40&amp;state=paid"[^>]*rel="next"/,
  );
  assert.doesNotMatch(middle, /[?&]q=/);

  const last = await render("Pagination", {
    path: "/inventory/orders",
    offset: 40,
    total: 60,
  });
  assert.match(last, /Page 3 of 3/);
  assert.doesNotMatch(last, /rel="next"/);

  const lost = await render("Pagination", {
    path: "/inventory/orders",
    offset: 400,
    total: 41,
  });
  assert.match(lost, /No results on this page/);
  assert.match(lost, /href="\/inventory\/orders\?offset=0"[^>]*>\s*First page/);
  assert.doesNotMatch(lost, /rel="prev"|rel="next"/);

  const single = await render("Pagination", {
    path: "/inventory/orders",
    offset: 0,
    total: 5,
  });
  assert.match(single, /1–5 of 5/);
  assert.doesNotMatch(single, /Page 1|rel=/);
  assert.equal(
    await render("Pagination", {
      path: "/inventory/orders",
      offset: 0,
      total: 5,
      placement: "top",
    }),
    "",
  );
});

test("Pagination hasNext mode never offers a dead final page when the total is unknown", async () => {
  const more = await render("Pagination", {
    path: "/inventory/history",
    offset: 20,
    hasNext: true,
    rowCount: 20,
    limit: 20,
  });
  assert.match(more, /Page 2/);
  assert.doesNotMatch(more, /Page 2 of/);
  assert.match(more, /21–40/);
  assert.match(more, /rel="next"/);
  const end = await render("Pagination", {
    path: "/inventory/history",
    offset: 20,
    hasNext: false,
    rowCount: 7,
  });
  assert.match(end, /21–27/);
  assert.doesNotMatch(end, /rel="next"/);
  assert.match(end, /rel="prev"/);
});

test("online orders copy is the same in every checkout mode and only the badge changes", () => {
  const modes = ["stripe-live", "stripe-test", "disabled"] as const;
  for (const mode of modes) {
    const copy = adminCheckoutCopy(mode);
    assert.equal(copy.ordersTitle, "Online orders");
    assert.equal(copy.ordersCaption, "Online orders");
    assert.equal(copy.orderDetailTitle, "Order detail");
    assert.match(copy.ordersEmpty, /No orders yet\. They appear here/);
    assert.equal(copy.ordersNotFound, "We couldn't find that order.");
  }
  assert.deepEqual(
    modes.map((mode) => adminCheckoutCopy(mode).modeBadge.label),
    ["Live checkout", "Test checkout", "Checkout off"],
  );
});

let browser: Browser;
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] === "1")
    browser = await (await import("@playwright/test")).chromium.launch();
});
test.after(async () => {
  await browser?.close();
});

domTest(
  "phone tab bars and filter chips scroll the active item into view and fade the clipped edge",
  async () => {
    const orders = await render("OrderWorkspaceNav", { current: "growth" });
    const css = [
      await readFile(new URL("src/styles/inventory-tokens.css", root), "utf8"),
      await readFile(new URL("src/styles/admin.css", root), "utf8"),
      await readFile(
        new URL("src/styles/inventory-controls.css", root),
        "utf8",
      ),
      await readFile(new URL("src/styles/inventory-shell.css", root), "utf8"),
    ].join("\n");
    const chips = `<nav class="inventory-chips is-scrollable" aria-label="Types">${Array.from(
      { length: 9 },
      (_, index) =>
        `<a href="#t${index}"${index === 7 ? ' aria-current="page"' : ""}>Movement type ${index}</a>`,
    ).join("")}</nav>`;
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap"><div class="inventory-pages">${orders}${chips}</div></main></body></html>`,
      );
      await page.addScriptTag({
        content: stripTypeScriptTypes(
          await readFile(new URL("src/client/inventory-nav.ts", root), "utf8"),
          { mode: "transform" },
        ),
      });
      const tabs = page.locator(".workspace-tabs");
      assert.equal(
        await tabs
          .locator(".segmented-nav")
          .evaluate((node) => node.scrollWidth > node.clientWidth),
        true,
        "five tabs overflow at 390px",
      );
      await page.waitForFunction(() =>
        document
          .querySelector(".workspace-tabs")!
          .hasAttribute("data-fade-start"),
      );
      assert.equal(
        await tabs.locator("[aria-current]").evaluate((node) => {
          const box = node.getBoundingClientRect();
          const bar = node.parentElement!.getBoundingClientRect();
          return box.left >= bar.left - 1 && box.right <= bar.right + 1;
        }),
        true,
        "active tab fully visible",
      );
      await page.waitForFunction(
        () =>
          getComputedStyle(
            document.querySelector(".workspace-tabs")!,
            "::before",
          ).opacity === "1",
      );
      const strip = page.locator(".inventory-chips");
      assert.equal(
        await strip.locator("[aria-current]").evaluate((node) => {
          const box = node.getBoundingClientRect();
          const bar = node.parentElement!.getBoundingClientRect();
          return box.left >= bar.left - 1 && box.right <= bar.right + 1;
        }),
        true,
        "active chip scrolled into view",
      );
      assert.equal(
        await strip.evaluate((node) => node.hasAttribute("data-fade-start")),
        true,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    } finally {
      await page.close();
    }
  },
);

async function renderLayout(
  path: string,
  props: Record<string, unknown>,
  slots?: Record<string, string>,
) {
  const layout = await import(
    await moduleUrl(new URL("src/layouts/AdminLayout.astro", root))
  );
  return (await AstroContainer.create()).renderToString(layout.default, {
    props: { orderAlertCount: 0, ...props },
    ...(slots ? { slots } : {}),
    request: new Request(`https://inventory.example.invalid${path}`),
    locals: {
      admin: { uid: "shell-uid", actorId: "shell-actor" },
      csrfToken: "shell-token",
      nonce: "shell-nonce",
    },
  });
}

test("AdminLayout sets one shared root, forwards the description and derives default crumbs", async () => {
  const html = await renderLayout("/inventory/pickups", {
    title: "Pickups",
    description: "Appointments for paid orders.",
  });
  assert.match(html, /<main[^>]*class="admin-wrap inventory-root"/);
  assert.match(
    html,
    /<p class="admin-page-description[^"]*">Appointments for paid orders\.<\/p>/,
  );
  assert.match(html, /aria-label="Breadcrumb"[\s\S]*?>\s*Orders\s*</);
  const custom = await renderLayout("/inventory/pickups", {
    title: "Pickups",
    crumbs: [
      { label: "Orders", href: "/inventory/orders" },
      { label: "Pickups" },
    ],
  });
  assert.doesNotMatch(custom, /admin-page-description/);
  const login = await renderLayout("/inventory/login", {
    title: "Sign in",
    publicShell: true,
  }).catch(() => "");
  assert.doesNotMatch(login, /inventory-root|admin-crumbs/);
});

domTest(
  "every legacy page root inherits the one 16px body size and tables stay 14px",
  async () => {
    const css = (
      await Promise.all(
        [
          "inventory-tokens.css",
          "admin.css",
          "inventory-theme.css",
          "inventory-shell.css",
        ].map((name) => readFile(new URL(`src/styles/${name}`, root), "utf8")),
      )
    ).join("\n");
    const roots = [
      "inventory-pages",
      "inventory-workspace",
      "maker-workspace",
      "pickup-app",
      "growth-workspace",
      "samples-workspace",
      "location-workspace",
    ];
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap inventory-root">${roots
          .map(
            (name) =>
              `<section class="${name}"><p>Body copy</p><table><tr><td>Cell</td></tr></table></section>`,
          )
          .join("")}</main></body></html>`,
      );
      const sizes = await page.evaluate(() =>
        [...document.querySelectorAll("main > section")].map((root) => ({
          name: root.className,
          body: getComputedStyle(root.querySelector("p")!).fontSize,
          cell: getComputedStyle(root.querySelector("td")!).fontSize,
        })),
      );
      for (const size of sizes) {
        assert.equal(size.body, "16px", `${size.name} body copy`);
        assert.ok(
          size.cell === "16px" || size.cell === "14px",
          `${size.name} cell ${size.cell}`,
        );
      }
      assert.equal(
        sizes.find((size) => size.name === "inventory-workspace")!.cell,
        "14px",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "the navbar, header and crumbs use the same inset and targets on home and every other page",
  async () => {
    const css = (
      await Promise.all(
        [
          "inventory-tokens.css",
          "admin.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-shell.css",
        ].map((name) => readFile(new URL(`src/styles/${name}`, root), "utf8")),
      )
    ).join("\n");
    const pages = [
      ["/inventory", { title: "Workspace home", crumbs: [] }],
      [
        "/inventory/orders",
        {
          title: "Online orders",
          crumbs: [
            { label: "Orders", href: "/inventory/orders" },
            { label: "Online orders" },
          ],
        },
      ],
      [
        "/inventory/pickups",
        {
          title: "Pickups",
          crumbs: [
            { label: "Orders", href: "/inventory/orders" },
            { label: "Pickups" },
          ],
        },
      ],
    ] as const;
    const page = await browser.newPage();
    try {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const measured: { brand: number; shell: number }[] = [];
        for (const [path, props] of pages) {
          const html = await renderLayout(path, { ...props, compact: true });
          await page.setContent(
            html.replace(
              "</head>",
              `<style>${css}\n${[...styles.values()].join("\n")}</style></head>`,
            ),
          );
          measured.push(
            await page.evaluate(() => ({
              brand: document
                .querySelector(".admin-brand")!
                .getBoundingClientRect().left,
              shell: document
                .querySelector(".admin-navbar-inner")!
                .getBoundingClientRect().width,
            })),
          );
          const small = await page
            .locator(".admin-brand small")
            .evaluate((node) => {
              const box = node.getBoundingClientRect();
              return (
                box.height <
                  parseFloat(getComputedStyle(node).lineHeight || "0") * 1.6 ||
                box.height < 24
              );
            });
          assert.equal(
            small,
            true,
            `${path} @${width} brand subtitle stays on one line`,
          );
          for (const link of await page.locator(".admin-crumbs a").all()) {
            const box = (await link.boundingBox())!;
            assert.ok(
              box.height >= 44 && box.width >= 44,
              `${path} @${width} crumb target ${box.width}x${box.height}`,
            );
          }
        }
        assert.deepEqual(
          measured.map((item) => item.brand),
          measured.map(() => measured[0]!.brand),
          `brand inset at ${width}`,
        );
        assert.deepEqual(
          measured.map((item) => item.shell),
          measured.map(() => measured[0]!.shell),
          `shell width at ${width}`,
        );
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "phone section tabs lead the page, stay pinned, clear focused fields and leave desktop untouched",
  async () => {
    const css = (
      await Promise.all(
        [
          "inventory-tokens.css",
          "admin.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-shell.css",
        ].map((name) => readFile(new URL(`src/styles/${name}`, root), "utf8")),
      )
    ).join("\n");
    const script = stripTypeScriptTypes(
      await readFile(new URL("src/client/inventory-nav.ts", root), "utf8"),
      { mode: "transform" },
    );
    const tabs = await render("OrderWorkspaceNav", { current: "growth" });
    const body = `<div class="inventory-pages">${tabs}<p class="admin-page-intro">Intro</p><label>Field <input id="field" /></label><div style="height: 2400px">Tall content</div><label>Late <input id="late" /></label><div style="height: 600px"></div></div>`;
    const html = await renderLayout(
      "/inventory/orders",
      {
        title: "Growth",
        crumbs: [
          { label: "Orders", href: "/inventory/orders" },
          { label: "Growth" },
        ],
        compact: true,
      },
      { default: body },
    );
    const sizes = [
      [320, 568],
      [360, 640],
      [390, 844],
      [430, 932],
      [568, 320],
      [667, 375],
      [844, 390],
    ] as const;
    for (const [width, height] of sizes) {
      const page = await browser.newPage({ viewport: { width, height } });
      try {
        await page.setContent(
          html.replace(
            "</head>",
            `<style>${css}\n${[...styles.values()].join("\n")}</style></head>`,
          ),
        );
        await page.addScriptTag({ content: script });
        const at = `${width}x${height}`;
        const layout = await page.evaluate(() => {
          const bar = document.querySelector(".workspace-subnav")!;
          const navbar = document.querySelector(".admin-header")!;
          const crumbs = document.querySelector(".admin-crumbs")!;
          return {
            below:
              bar.getBoundingClientRect().top >=
              navbar.getBoundingClientRect().bottom - 1,
            above:
              bar.getBoundingClientRect().bottom <=
              crumbs.getBoundingClientRect().top,
            label: bar.querySelector("nav")!.getAttribute("aria-label"),
          };
        });
        assert.deepEqual(
          layout,
          { below: true, above: true, label: "Order workspaces" },
          `${at} tabs sit between navbar and breadcrumb`,
        );
        for (const y of [200, 900, 2500]) {
          await page.evaluate((top) => scrollTo(0, top), y);
          await page.waitForFunction(() =>
            document
              .querySelector(".workspace-subnav")!
              .hasAttribute("data-stuck"),
          );
          const top = await page.evaluate(
            () =>
              document
                .querySelector(".workspace-subnav")!
                .getBoundingClientRect().top,
          );
          assert.ok(Math.abs(top) < 0.5, `${at} pinned at ${y}: ${top}`);
        }
        const state = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>(".workspace-subnav")!;
          const current = bar
            .querySelector("[aria-current]")!
            .getBoundingClientRect();
          const strip = bar
            .querySelector(".segmented-nav")!
            .getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            barWidth:
              Math.round(bar.getBoundingClientRect().width) - innerWidth,
            currentVisible:
              current.left >= strip.left - 1 &&
              current.right <= strip.right + 1,
            clearance:
              parseFloat(
                getComputedStyle(document.documentElement).scrollPaddingTop,
              ) - bar.getBoundingClientRect().height,
            height: parseFloat(
              document.documentElement.style.getPropertyValue(
                "--inventory-subnav-height",
              ),
            ),
            shadow: getComputedStyle(bar).boxShadow !== "none",
          };
        });
        assert.equal(state.overflow, 0, `${at} no horizontal overflow`);
        assert.equal(state.barWidth, 0, `${at} bar spans the viewport`);
        assert.equal(state.currentVisible, true, `${at} current tab visible`);
        assert.ok(state.clearance > 0, `${at} anchors clear the bar`);
        assert.ok(state.height > 40, `${at} published height`);
        assert.equal(state.shadow, true, `${at} shadow while stuck`);
        await page.evaluate(() => scrollTo(0, 3100));
        await page.locator("#late").focus();
        const reveal = await page.evaluate(() => ({
          field: document.getElementById("late")!.getBoundingClientRect().top,
          bar: document
            .querySelector(".workspace-subnav")!
            .getBoundingClientRect().bottom,
        }));
        assert.ok(
          reveal.field >= reveal.bar,
          `${at} focused field clears the bar`,
        );
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForFunction(
          () =>
            !document
              .querySelector(".workspace-subnav")!
              .hasAttribute("data-stuck"),
        );
      } finally {
        await page.close();
      }
    }
    for (const width of [768, 1440]) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
      });
      try {
        await page.setContent(
          html.replace(
            "</head>",
            `<style>${css}\n${[...styles.values()].join("\n")}</style></head>`,
          ),
        );
        const desktop = await page.evaluate(() => {
          const bar = document.querySelector(".workspace-subnav")!;
          const heading = document.querySelector(".admin-page-heading")!;
          return {
            display: getComputedStyle(bar).display,
            main: getComputedStyle(document.querySelector("main")!).display,
            after:
              bar.querySelector(".workspace-tabs")!.getBoundingClientRect()
                .top >= heading.getBoundingClientRect().bottom,
          };
        });
        assert.deepEqual(
          desktop,
          { display: "contents", main: "block", after: true },
          `${width}px keeps tabs below the heading in normal flow`,
        );
      } finally {
        await page.close();
      }
    }
  },
);
