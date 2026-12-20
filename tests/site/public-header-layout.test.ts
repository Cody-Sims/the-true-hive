import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const origin = "https://header.example.invalid";
const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
const PHONE = "(423) 555-0100";

const inline = (code: string) =>
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

interface Variant {
  uat?: boolean;
  phone?: boolean;
  admin?: boolean;
  testCheckout?: boolean;
  path?: string;
}

// Server-only modules are replaced so the real SiteLayout renders without a database.
function fakes(variant: Variant): Record<string, string> {
  const phone = variant.phone === false ? "" : PHONE;
  return {
    "server/config.ts": `export const readConfig = () => ({
      siteOrigin: "https://header.example.invalid", indexable: false, uatShowcase: false,
      contact: { phone: ${JSON.stringify(phone)}, phoneHref: ${JSON.stringify(phone ? "tel:+14235550100" : "tel:")}, facebook: null, instagram: null },
    });`,
    "server/commerce/config.ts": `export const getCheckoutPresentation = () => ({ enabled: true, mode: ${JSON.stringify(variant.testCheckout ? "stripe-test" : "stripe-live")}, locationKey: "fixture" });`,
  };
}

async function renderLayout(variant: Variant) {
  const fake = fakes(variant);
  const cache = new Map<string, Promise<string>>();
  const cssFiles = new Map<string, string>();
  async function moduleUrl(file: URL): Promise<string> {
    const cached = cache.get(file.href);
    if (cached) return cached;
    const pending = (async () => {
      const stub = Object.entries(fake).find(([suffix]) =>
        file.pathname.endsWith(suffix),
      );
      if (stub) return inline(stub[1]);
      const source = await readFile(file, "utf8");
      let code: string;
      if (file.pathname.endsWith(".astro"))
        code = transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        }).code;
      else code = stripTypeScriptTypes(source, { mode: "transform" });
      const replacements: { start: number; end: number; text: string }[] = [];
      for (const item of parse(code)[0]) {
        if (!item.specifier) continue;
        let text: string;
        if (item.specifier.endsWith(".css")) {
          const cssUrl = new URL(item.specifier, file);
          if (!cssFiles.has(cssUrl.href))
            cssFiles.set(cssUrl.href, await readFile(cssUrl, "utf8"));
          text = "data:text/javascript,export default {}";
        } else if (item.specifier.endsWith("?url"))
          text = inline(`export default "/asset";`);
        else if (item.specifier.startsWith("."))
          text = await moduleUrl(new URL(item.specifier, file));
        else text = import.meta.resolve(item.specifier);
        replacements.push({ start: item.start, end: item.end, text });
      }
      for (const item of replacements.reverse())
        code = code.slice(0, item.start) + item.text + code.slice(item.end);
      return inline(code);
    })();
    cache.set(file.href, pending);
    return pending;
  }
  const previous = process.env["HIVE_HOSTING_ENV"];
  if (variant.uat) process.env["HIVE_HOSTING_ENV"] = "uat";
  else delete process.env["HIVE_HOSTING_ENV"];
  try {
    const layout = await import(
      await moduleUrl(new URL("src/layouts/SiteLayout.astro", root))
    );
    const container = await AstroContainer.create();
    const path = variant.path ?? "/goods";
    const html = await container.renderToString(layout.default, {
      props: { title: "Shop", description: "Header layout fixture", path },
      slots: { default: "<h1>Header layout fixture</h1>" },
      request: new Request(`${origin}${path}`),
      locals: {
        nonce: "n",
        ...(variant.admin ? { admin: { uid: "u", actorId: "a" } } : {}),
      },
    });
    return { html, css: [...cssFiles.values()].join("\n") };
  } finally {
    if (previous === undefined) delete process.env["HIVE_HOSTING_ENV"];
    else process.env["HIVE_HOSTING_ENV"] = previous;
  }
}

test("the phone menu carries Call us from config, and the desktop Call action stays", async () => {
  const withPhone = (await renderLayout({})).html;
  assert.match(
    withPhone,
    /<a class="header-call" href="tel:\+14235550100">\s*Call\s*<\/a>/,
  );
  assert.match(
    withPhone,
    /<a class="menu-call" href="tel:\+14235550100">[\s\S]*?Call us[\s\S]*?\(423\) 555-0100/,
  );
  const withoutPhone = (await renderLayout({ phone: false })).html;
  assert.doesNotMatch(withoutPhone, /header-call|menu-call|tel:/);
});

test("the strips keep their full copy and landmarks and add one-line phone copy", async () => {
  const uat = (await renderLayout({ uat: true })).html;
  assert.match(uat, /aria-label="Preview information"/);
  assert.match(uat, /Demo inventory\. No real payments or pickups\./);
  assert.match(
    uat,
    /<span class="strip-short" aria-hidden="true">\s*Demo inventory \u00b7 no real payments or pickups/,
  );
  assert.match(uat, /Local Pickup Only/);
  const stripe = (await renderLayout({ testCheckout: true })).html;
  assert.match(stripe, /aria-label="Shopping information"/);
  assert.doesNotMatch((await renderLayout({})).html, /opening-note/);
});

// ---- Browser tests ---------------------------------------------------------------------

let browser: Browser;
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] !== "1") return;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: root.pathname },
    timeout: 10000,
  });
});
test.after(async () => {
  await browser?.close();
});

const PHONES = [
  [320, 568],
  [360, 640],
  [375, 667],
  [390, 844],
  [412, 915],
  [430, 932],
  [568, 320],
  [667, 375],
  [844, 390],
  [768, 1024],
] as const;
const DESKTOPS = [
  [941, 800],
  [1100, 800],
  [1280, 800],
] as const;

async function mount(
  page: Page,
  variant: Variant,
  size: readonly [number, number],
  cartCount = "",
) {
  const { html, css } = await renderLayout(variant);
  await page.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(".ts")) {
      const code = stripTypeScriptTypes(
        await readFile(new URL(url.pathname.slice(1), root), "utf8"),
        { mode: "transform" },
      );
      return route.fulfill({ contentType: "text/javascript", body: code });
    }
    return route.fulfill({
      contentType: "text/html",
      body: html
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
        .replace("</head>", () => `<style>${css}</style></head>`)
        .replace(
          "</body>",
          `<script type="module" src="/src/client/site-header.ts"></script></body>`,
        ),
    });
  });
  await page.setViewportSize({ width: size[0], height: size[1] });
  await page.goto(`${origin}${variant.path ?? "/goods"}`);
  await page.locator("[data-site-menu]").evaluate(() => undefined);
  if (cartCount)
    await page.evaluate((count) => {
      document
        .querySelectorAll("[data-cart-count]")
        .forEach((node) => (node.textContent = count));
    }, cartCount);
}

let shot = 0;
async function snap(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({
      path: `${screenshots}/header-${name}-${Date.now()}-${shot++}.png`,
    });
}

/** Runs in the page: header row, strips and (when open) the menu panel. */
function headerAudit(enlarged: boolean): string[] {
  const out: string[] = [];
  const shown = (el: Element) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      box.width > 1 &&
      box.height > 1 &&
      !el.closest("[hidden]")
    );
  };
  const name = (el: Element) =>
    `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}[${(el.textContent ?? "").trim().slice(0, 18)}]`;
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width)
    out.push(`page overflows ${document.documentElement.scrollWidth}>${width}`);
  const frame = document.querySelector("[data-public-header]")!;
  if (frame.scrollWidth > frame.clientWidth)
    out.push("header frame overflows horizontally");

  const items = [
    ...frame.querySelectorAll(
      ".brand, .site-menu-toggle, .header-call, .header-cart, .site-nav a, .site-header-controls > *, .workspace-nav-label, .workspace-nav-links a",
    ),
  ].filter(shown);
  for (let i = 0; i < items.length; i++) {
    const a = items[i]!.getBoundingClientRect();
    if (a.left < -0.5 || a.right > width + 0.5)
      out.push(`${name(items[i]!)} is off-screen`);
    if (!items[i]!.matches(".workspace-nav-label") && a.height < 43.5)
      out.push(`${name(items[i]!)} is ${Math.round(a.height)}px tall`);
    if (
      items[i]!.matches(".site-menu-toggle, .site-appearance") &&
      a.width < 43.5
    )
      out.push(`${name(items[i]!)} is ${Math.round(a.width)}px wide`);
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j]!.getBoundingClientRect();
      if (items[i]!.contains(items[j]!) || items[j]!.contains(items[i]!))
        continue;
      if (
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
      )
        out.push(`${name(items[i]!)} overlaps ${name(items[j]!)}`);
    }
  }

  // Words must not break mid-word anywhere in the header or the strips.
  const textHosts = [
    ...document.querySelectorAll("[data-public-header] *, .top-strips *"),
  ].filter(shown);
  for (const host of textHosts)
    for (const node of host.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.textContent ?? "";
      for (const match of text.matchAll(/\S{4,}/g)) {
        const range = document.createRange();
        range.setStart(node, match.index!);
        range.setEnd(node, match.index! + match[0].length);
        const tops = new Set(
          [...range.getClientRects()].map((q) => Math.round(q.top)),
        );
        if (tops.size > 1) out.push(`"${match[0]}" breaks mid-word`);
      }
    }

  // Strips: one unwrapped line each on phones, never sticky, readable and high contrast.
  const parse = (value: string) =>
    (value.match(/[\d.]+/g) ?? []).map(Number) as number[];
  const channel = (value: number) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb: number[]) =>
    0.2126 * channel(rgb[0]!) +
    0.7152 * channel(rgb[1]!) +
    0.0722 * channel(rgb[2]!);
  const backdrop = (el: Element) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const color = parse(getComputedStyle(n).backgroundColor);
      if (color.length >= 3 && (color[3] ?? 1) > 0.99) return color;
    }
    return [255, 255, 255];
  };
  const phone = width <= 640;
  for (const strip of document.querySelectorAll(
    ".opening-note, .fulfillment-bar",
  )) {
    for (let n: Element | null = strip; n; n = n.parentElement)
      if (["sticky", "fixed"].includes(getComputedStyle(n).position))
        out.push(`${name(strip)} is ${getComputedStyle(n).position}`);
    const line = strip.querySelector(phone ? ".strip-short" : ".wrap")!;
    const text = (
      phone ? line : strip.querySelector(".wrap > :first-child")!
    ) as HTMLElement;
    const style = getComputedStyle(text);
    const a = luminance(parse(style.color));
    const b = luminance(backdrop(strip));
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) out.push(`${name(strip)} contrast ${ratio.toFixed(2)}`);
    if (parseFloat(style.fontSize) < 12)
      out.push(`${name(strip)} font ${style.fontSize}`);
    if (phone && !enlarged) {
      const box = strip.getBoundingClientRect();
      if (box.height > 30) out.push(`${name(strip)} is ${box.height}px tall`);
      if ((line as HTMLElement).scrollWidth > (line as HTMLElement).clientWidth)
        out.push(`${name(strip)} copy is truncated`);
      if (!shown(line)) out.push(`${name(strip)} short copy hidden`);
    }
  }
  return [...new Set(out)];
}

const VARIANTS: Record<string, Variant> = {
  worst: { uat: true, admin: true, phone: true },
  plain: {},
};

for (const size of PHONES) {
  domTest(
    `phone header ${size[0]}x${size[1]}: Menu is rightmost, Call lives in the menu, strips stay on one line`,
    { timeout: 120000 },
    async () => {
      for (const [label, variant] of Object.entries(VARIANTS)) {
        const page = await (await browser.newContext()).newPage();
        const at = `${label}@${size[0]}x${size[1]}`;
        try {
          await mount(page, variant, size, label === "worst" ? " (12345)" : "");
          const menu = page.getByRole("button", { name: "Menu", exact: true });
          await menu.waitFor();
          assert.deepEqual(
            await page.evaluate(headerAudit, false),
            [],
            `${at} closed`,
          );

          const row = await page.evaluate(() => {
            const box = (selector: string) =>
              document.querySelector(selector)!.getBoundingClientRect();
            const [brand, cart, toggle] = [
              box(".brand"),
              box(".header-cart"),
              box("[data-site-menu]"),
            ];
            return { brand, cart, toggle };
          });
          assert.ok(row.brand.right <= row.cart.left + 0.5, `${at} brand|cart`);
          assert.ok(row.cart.right <= row.toggle.left + 0.5, `${at} cart|menu`);
          for (const item of [row.brand, row.cart])
            assert.ok(
              item.top < row.toggle.bottom && row.toggle.top < item.bottom,
              `${at} one header row`,
            );
          assert.equal(
            await page.locator(".header-call").isVisible(),
            false,
            `${at} Call is not a header button`,
          );
          assert.equal(
            await page.locator("#site-header-panel").isVisible(),
            false,
          );
          await snap(page, `${label}-closed-${size[0]}x${size[1]}`);

          // Keyboard: Enter opens, Esc closes and returns focus to the toggle.
          await menu.focus();
          await menu.press("Enter");
          assert.equal(await menu.getAttribute("aria-expanded"), "true");
          assert.deepEqual(
            await page.evaluate(headerAudit, false),
            [],
            `${at} open`,
          );
          const call = page.locator("#site-header-panel .menu-call");
          await call.waitFor();
          assert.equal(await call.getAttribute("href"), "tel:+14235550100");
          assert.match(
            (await call.textContent()) ?? "",
            /Call us\s+\(423\) 555-0100/,
          );
          assert.ok((await call.boundingBox())!.height >= 44);
          if (label === "worst") await snap(page, `open-${size[0]}x${size[1]}`);

          const AxeBuilder = (await import("@axe-core/playwright")).default;
          const axe = await new AxeBuilder({ page })
            .include("[data-public-header]")
            .analyze();
          assert.deepEqual(
            axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`),
            [],
            `${at} axe`,
          );

          const appearance = page.locator(
            "#site-header-panel .site-appearance",
          );
          assert.ok(await appearance.locator(".appearance-label").isVisible());
          assert.ok((await appearance.boundingBox())!.height >= 44);
          const states = [];
          for (let i = 0; i < 2; i++) {
            states.push({
              text: (
                (await appearance.locator(".appearance-label").textContent()) ??
                ""
              ).trim(),
              aria: await appearance.getAttribute("aria-label"),
              icons: await appearance
                .locator("svg")
                .evaluateAll((svgs) =>
                  svgs
                    .filter((svg) => getComputedStyle(svg).display !== "none")
                    .map((svg) => svg.getAttribute("data-appearance-icon")),
                ),
            });
            await appearance.press("Enter");
            assert.equal(
              await appearance.evaluate((n) => document.activeElement === n),
              true,
            );
          }
          assert.equal(
            states[0]!.text,
            states[0]!
              .aria!.replace("Switch to ", "")
              .replace(/^./, (c) => c.toUpperCase()),
          );
          assert.equal(
            states[1]!.text,
            states[1]!
              .aria!.replace("Switch to ", "")
              .replace(/^./, (c) => c.toUpperCase()),
          );
          assert.notEqual(states[0]!.text, states[1]!.text);
          // The icon names the mode the row switches to.
          for (const state of states)
            assert.deepEqual(state.icons, [
              state.text === "Dark mode" ? "moon" : "sun",
            ]);

          await page.keyboard.press("Escape");
          assert.equal(await menu.getAttribute("aria-expanded"), "false");
          assert.equal(
            await menu.evaluate((n) => document.activeElement === n),
            true,
          );
          assert.equal(
            await page.locator("#site-header-panel").isVisible(),
            false,
          );
          await page.emulateMedia({ colorScheme: "dark" });
          await page.evaluate(() => {
            document.documentElement.dataset["colorMode"] = "dark";
          });
          assert.deepEqual(
            await page.evaluate(headerAudit, false),
            [],
            `${at} dark`,
          );
          if (label === "worst") await snap(page, `dark-${size[0]}x${size[1]}`);
        } finally {
          await page.context().close();
        }
      }
    },
  );
}

domTest(
  "desktop header keeps the compact icon-only toggle and the Call action",
  { timeout: 120000 },
  async () => {
    for (const size of DESKTOPS) {
      const page = await (await browser.newContext()).newPage();
      try {
        await mount(page, VARIANTS["worst"]!, size, " (12345)");
        const at = `desktop@${size[0]}`;
        assert.deepEqual(await page.evaluate(headerAudit, false), [], at);
        assert.equal(await page.locator(".header-call").isVisible(), true);
        assert.ok(
          (await page.locator(".header-call").boundingBox())!.height >= 44,
        );
        assert.equal(await page.locator(".menu-call").isVisible(), false);
        assert.equal(await page.locator("[data-site-menu]").isVisible(), false);
        const toggle = page.locator("[data-site-appearance]");
        assert.equal(
          await toggle.locator(".appearance-label").isVisible(),
          false,
        );
        const box = (await toggle.boundingBox())!;
        assert.ok(box.width >= 44 && box.width < 60, `${at} icon-only toggle`);
        await snap(page, `desktop-${size[0]}`);
      } finally {
        await page.context().close();
      }
    }
  },
);

domTest(
  "enlarged text (200%) never overflows or overlaps the header and strips at 320 and 390",
  { timeout: 120000 },
  async () => {
    for (const width of [320, 390]) {
      for (const [label, variant] of Object.entries(VARIANTS)) {
        const page = await (await browser.newContext()).newPage();
        const at = `${label}@${width} 200%`;
        try {
          await mount(page, variant, [width, 844], " (12345)");
          await page.evaluate(() => {
            document.documentElement.style.fontSize = "200%";
          });
          const menu = page.getByRole("button", { name: "Menu", exact: true });
          assert.deepEqual(
            await page.evaluate(headerAudit, true),
            [],
            `${at} closed`,
          );
          await menu.click();
          assert.deepEqual(
            await page.evaluate(headerAudit, true),
            [],
            `${at} open`,
          );
          await snap(page, `${label}-200-${width}`);
        } finally {
          await page.context().close();
        }
      }
    }
  },
);
