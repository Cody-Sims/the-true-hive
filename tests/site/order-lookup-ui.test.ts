import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";
import {
  normalizeReference,
  retryHint,
  LOOKUP_NOT_FOUND,
} from "../../src/client/order-lookup-input.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://lookup.example.invalid";
const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];

const inline = (code: string) =>
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

// Server-only modules are replaced so the page renders without a database.
function createLoader(fakes: Record<string, string>) {
  const cache = new Map<string, Promise<string>>();
  const cssFiles = new Map<string, string>();
  const scoped: string[] = [];
  async function moduleUrl(file: URL): Promise<string> {
    const cached = cache.get(file.href);
    if (cached) return cached;
    const pending = (async () => {
      const fake = Object.entries(fakes).find(([suffix]) =>
        file.pathname.endsWith(suffix),
      );
      if (fake) return inline(fake[1]);
      const source = await readFile(file, "utf8");
      let code: string;
      if (file.pathname.endsWith(".astro")) {
        const compiled = transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        });
        scoped.push(...compiled.css);
        code = compiled.code;
      } else code = stripTypeScriptTypes(source, { mode: "transform" });
      const replacements: { start: number; end: number; text: string }[] = [];
      for (const item of parse(code)[0]) {
        if (!item.specifier) continue;
        let text: string;
        if (item.specifier.endsWith(".css")) {
          // Astro's own style imports are already returned in compiled.css.
          if (!item.specifier.includes(".astro")) {
            const cssUrl = new URL(item.specifier, file);
            if (!cssFiles.has(cssUrl.href))
              cssFiles.set(cssUrl.href, await readFile(cssUrl, "utf8"));
          }
          text = "data:text/javascript,export default {}";
        } else if (item.specifier.endsWith("?url")) {
          text = inline(`export default "/asset";`);
        } else if (item.specifier.startsWith(".")) {
          text = await moduleUrl(new URL(item.specifier, file));
        } else text = import.meta.resolve(item.specifier);
        replacements.push({ start: item.start, end: item.end, text });
      }
      for (const item of replacements.reverse())
        code = code.slice(0, item.start) + item.text + code.slice(item.end);
      return inline(code);
    })();
    cache.set(file.href, pending);
    return pending;
  }
  return {
    // The lookup is opt-in, so renders enable it explicitly unless a case passes another value.
    async renderPage(lookupEnabled: string | null = "true") {
      const previous = process.env["ORDER_LOOKUP_ENABLED"];
      if (lookupEnabled === null) delete process.env["ORDER_LOOKUP_ENABLED"];
      else process.env["ORDER_LOOKUP_ENABLED"] = lookupEnabled;
      try {
        const component = await import(
          await moduleUrl(new URL("src/pages/orders/index.astro", root))
        );
        const container = await AstroContainer.create();
        const response = await container.renderToResponse(component.default, {
          request: new Request(`${origin}/orders`),
          locals: { nonce: "n" },
        });
        return {
          response,
          html: await response.text(),
          css: [...cssFiles.values(), ...scoped].join("\n"),
        };
      } finally {
        if (previous === undefined) delete process.env["ORDER_LOOKUP_ENABLED"];
        else process.env["ORDER_LOOKUP_ENABLED"] = previous;
      }
    },
  };
}

const POOL = "export const getAdminPool = () => ({});";
const CHECKOUT =
  'export const getCheckoutPresentation = () => ({ enabled: true, mode: "stripe-live", locationKey: "fixture-stock" });';
const memberFake = (member: boolean) =>
  `export async function readMemberSession(){return ${
    member
      ? `{customerId:"c",firebaseUid:"u",email:"synthetic@example.invalid",displayFirstName:"Casey",referralCode:"r",role:"member",csrfToken:"t"}`
      : "null"
  }}`;
const fakes = (member: boolean) => ({
  "server/admin/pool.ts": POOL,
  "server/commerce/config.ts": CHECKOUT,
  "server/auth/member.ts": memberFake(member),
});

async function siteCss() {
  const read = (name: string) =>
    readFile(new URL(`src/styles/${name}`, root), "utf8");
  return (
    (await read("hive-type.css")) +
    (await read("site.css")) +
    (await read("golden.css"))
  );
}

test("the lookup page is private, noindex, and honest without script", async () => {
  const { response, html } = await createLoader(fakes(false)).renderPage();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow"/);
  assert.doesNotMatch(html, /rel="canonical"/);
  assert.match(html, /<h1[^>]*>Find your order<\/h1>/);
  assert.match(html, /An order number alone cannot restore access/);
  assert.match(html, /<noscript>[\s\S]*JavaScript is required/);
  // Without script the panels stay hidden, so the form is never submitted as a GET with an email.
  assert.match(html, /data-lookup-form-panel[\s\S]{0,60}hidden/);
  assert.match(html, /<form[^>]*method="post"/);
  assert.doesNotMatch(html, /autofocus/);
  assert.doesNotMatch(html, /\b(?:GMT|UTC)\b|America\//);
  assert.doesNotMatch(html, /data-lookup-member-panel/);
  assert.match(html, /<a href="\/rewards">Sign in on Hive Rewards<\/a>/);
});

test("the lookup form is labelled and uses the right input hints", async () => {
  const { html } = await createLoader(fakes(false)).renderPage();
  const input = (id: string) =>
    html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? "";
  for (const id of ["order-lookup-reference", "order-lookup-email"])
    assert.match(html, new RegExp(`<label[^>]*for="${id}"`));
  const email = input("order-lookup-email");
  assert.match(email, /type="email"/);
  assert.match(email, /autocomplete="email"/);
  assert.match(email, /inputmode="email"/);
  assert.match(email, /aria-describedby="order-lookup-email-error"/);
  const reference = input("order-lookup-reference");
  assert.match(reference, /autocomplete="off"/);
  assert.match(reference, /autocapitalize="characters"/);
  assert.match(reference, /maxlength="36"/);
  assert.match(
    html,
    /role="status"[^>]*aria-live="polite"[^>]*data-lookup-status/,
  );
});

test("the lookup is opt-in: unless ORDER_LOOKUP_ENABLED is exactly true the page, header and footer say or show nothing about it", async () => {
  for (const value of [null, "false", "", "yes", "TRUE", "true "]) {
    const { response, html } = await createLoader(fakes(true)).renderPage(
      value,
    );
    const label = String(value);
    assert.equal(response.status, 200, label);
    assert.equal(response.headers.get("cache-control"), "no-store", label);
    assert.match(response.headers.get("x-robots-tag") ?? "", /noindex/, label);
    assert.match(
      html,
      /<meta name="robots" content="noindex, nofollow"/,
      label,
    );
    assert.match(
      html,
      /Order lookup is temporarily unavailable\. Use the same browser you\s+checked out with, or <a href="\/contact">contact the shop<\/a>\./,
      label,
    );
    assert.match(html, /<h1[^>]*>Find your order<\/h1>/, label);
    assert.doesNotMatch(html, /<form[^>]*method="post"/, label);
    assert.doesNotMatch(html, /data-order-lookup(?!-unavailable)/, label);
    assert.doesNotMatch(html, /Signed in as/, label);
    assert.doesNotMatch(html, /href="\/orders"/, label);
    assert.doesNotMatch(html, /Find my order/, label);
  }
});

test("the enabled lookup shows the header and footer links", async () => {
  const { html } = await createLoader(fakes(false)).renderPage("true");
  assert.match(
    html,
    /class="header-contact header-find-order"[^>]*href="\/orders"/,
  );
  assert.match(html, /<a href="\/orders">Find my order<\/a>/);
});

test("signed-in members see Your orders first and the guest form second", async () => {
  const { html } = await createLoader(fakes(true)).renderPage();
  assert.ok(
    html.indexOf("Your orders") < html.indexOf("Ordered as a guest?"),
    "member panel precedes the guest form",
  );
  assert.match(html, /Signed in as <strong>Casey<\/strong>/);
  assert.doesNotMatch(html, /synthetic@example\.invalid/);
});

test("the public header, footer and checkout return page link to the lookup", async () => {
  const layout = await readFile(
    new URL("src/layouts/SiteLayout.astro", root),
    "utf8",
  );
  assert.match(
    layout,
    /class="header-contact header-find-order"[\s\S]*?href="\/orders"/,
  );
  assert.match(layout, /<a href="\/orders">Find my order<\/a>/);
  // The tested main and footer navigation lists stay unchanged.
  const main = layout.match(
    /aria-label="Main navigation">([\s\S]*?)<\/nav>/,
  )![1]!;
  assert.doesNotMatch(main, /\/orders/);
  const colophon = layout.match(
    /aria-label="Footer navigation">([\s\S]*?)<\/nav>/,
  )![1]!;
  assert.doesNotMatch(colophon, /\/orders/);
  const returned = await readFile(
    new URL("src/pages/checkout/return.astro", root),
    "utf8",
  );
  assert.match(
    returned,
    /Using a different device\? <a href="\/orders">Find your order<\/a>/,
  );
  // Both entry points are hidden while the lookup is off.
  assert.match(
    returned,
    /orderLookupEnabled && \(\s*<p class="checkout-return-find"/,
  );
  assert.match(
    layout,
    /config\.orderLookupEnabled && \(\s*<a\s+class="header-contact header-find-order"/,
  );
  assert.match(
    layout,
    /config\.orderLookupEnabled &&[\s\S]{0,40}<a href="\/orders">Find my order<\/a>/,
  );
});

test("lookup styles use public tokens only", async () => {
  const css = await readFile(
    new URL("src/styles/order-lookup.css", root),
    "utf8",
  );
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /var\(--inv-/);
});

test("order references are normalised and rate-limit hints are readable", () => {
  assert.equal(normalizeReference(" #a6f9 5e95 "), "A6F95E95");
  assert.equal(retryHint("300"), "about 5 minutes");
  assert.equal(retryHint("30"), "a minute");
  assert.equal(retryHint(null), "a few minutes");
  assert.equal(retryHint("nonsense"), "a few minutes");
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

const REFERENCE = "A6F95E95";
const EMAIL = "synthetic.guest@example.invalid";
const publicSite = {
  key: "synthetic-point",
  label: "Synthetic pickup point",
  area: "Component fixture only",
  timezone: "America/New_York",
  revision: 3,
};
const paidOrder = {
  id: "a6f95e95-3333-4333-8333-333333333333",
  state: "paid",
  revision: 4,
  createdAt: "2026-11-18T10:00:00Z",
  booking: null,
  helpRequested: false,
  sites: [publicSite],
  instructions: null,
  canSchedule: true,
};
const context = {
  enabled: true,
  settingsRevision: 2,
  csrfToken: "synthetic-customer-csrf",
  orders: [paidOrder],
};

const slotFor = (hour: number) => ({
  id: `synthetic-slot-${hour}`,
  siteKey: publicSite.key,
  siteRevision: 3,
  date: "2026-12-21",
  timezone: publicSite.timezone,
  startsAt: `2026-12-21T${String(hour).padStart(2, "0")}:00:00Z`,
  endsAt: `2026-12-21T${String(hour).padStart(2, "0")}:30:00Z`,
  label: "Synthetic returned slot",
});
const availability = {
  site: publicSite,
  settingsRevision: 2,
  orderRevision: 4,
  bookingRevision: null,
  slots: Array.from({ length: 12 }, (_, index) => slotFor(10 + index)),
};

interface Calls {
  lookups: { body: string; contentType: string | undefined }[];
  contexts: string[];
  availabilities: string[];
  clears: number;
}
interface Scenario {
  lookup?: () => {
    status: number;
    body: unknown;
    headers?: Record<string, string>;
  };
  contextFor?: (source: string | null) => { status: number; body: unknown };
  availability?: unknown;
  availabilityStatus?: number;
}

async function open(
  page: Page,
  scenario: Scenario = {},
  options: { member?: boolean; width?: number; height?: number } = {},
) {
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  const { html, css } = await createLoader(
    fakes(Boolean(options.member)),
  ).renderPage();
  const style = (await siteCss()) + css;
  const calls: Calls = {
    lookups: [],
    contexts: [],
    availabilities: [],
    clears: 0,
  };
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/pickup/lookup/clear") {
      calls.clears++;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}",
      });
    }
    if (url.pathname === "/api/pickup/lookup") {
      calls.lookups.push({
        body: request.postData() ?? "",
        contentType: request.headers()["content-type"],
      });
      const result = scenario.lookup?.() ?? {
        status: 200,
        body: { found: true, orderCount: 1 },
      };
      return route.fulfill({
        status: result.status,
        contentType: "application/json",
        headers: result.headers ?? {},
        body: JSON.stringify(result.body),
      });
    }
    if (url.pathname === "/api/pickup/context") {
      calls.contexts.push(url.search);
      const source = url.searchParams.get("source");
      const result =
        scenario.contextFor?.(source) ??
        (source
          ? { status: 200, body: context }
          : {
              status: 401,
              body: { error: { code: "PICKUP_ACCESS_REQUIRED", message: "x" } },
            });
      return route.fulfill({
        status: result.status,
        contentType: "application/json",
        body: JSON.stringify(result.body),
      });
    }
    if (url.pathname === "/api/pickup/availability") {
      calls.availabilities.push(url.search);
      return route.fulfill({
        status: scenario.availabilityStatus ?? 200,
        contentType: "application/json",
        body: JSON.stringify(scenario.availability ?? availability),
      });
    }
    if (url.pathname.endsWith(".ts")) {
      const code = stripTypeScriptTypes(
        await readFile(new URL(url.pathname.slice(1), root), "utf8"),
        { mode: "transform" },
      );
      return route.fulfill({ contentType: "text/javascript", body: code });
    }
    const document = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
      .replace("</head>", () => `<style>${style}</style></head>`)
      .replace(
        "</body>",
        `<script type="module" src="/src/client/site-header.ts"></script><script type="module" src="/src/client/order-lookup.ts"></script></body>`,
      );
    return route.fulfill({ contentType: "text/html", body: document });
  });
  if (options.width)
    await page.setViewportSize({
      width: options.width,
      height: options.height ?? 900,
    });
  await page.goto(`${origin}/orders`);
  return calls;
}

const fill = async (page: Page, reference = REFERENCE, email = EMAIL) => {
  await page.getByLabel("Order number").fill(reference);
  await page.getByLabel("Email used at checkout").fill(email);
};
const submit = (page: Page) =>
  page.getByRole("button", { name: "Find my order" }).click();
const activeId = (page: Page) =>
  page.evaluate(() => document.activeElement?.id ?? "");
let shot = 0;
async function snap(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({
      path: `${screenshots}/lookup-${name}-${Date.now()}-${shot++}.png`,
      fullPage: true,
    });
}

domTest("a guest sees the form first and nothing private", async () => {
  const page = await browser.newPage();
  const calls = await open(page);
  await page.getByLabel("Order number").waitFor();
  assert.equal(calls.contexts.length, 0);
  assert.equal(
    await page.locator("[data-lookup-result-panel]").isVisible(),
    false,
  );
  assert.equal(await activeId(page), "");
  await page.close();
});

domTest(
  "a successful lookup shows the shared pickup card and wipes the form",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page);
    await fill(page, ` #${REFERENCE.toLowerCase()} `, ` ${EMAIL} `);
    await submit(page);
    await page
      .getByRole("heading", { name: "Your order", exact: true })
      .waitFor();
    await page.locator("[data-pickup-content] .pickup-card").first().waitFor();
    assert.equal(calls.lookups.length, 1);
    assert.equal(calls.lookups[0]!.contentType, "application/json");
    assert.deepEqual(JSON.parse(calls.lookups[0]!.body), {
      reference: REFERENCE,
      email: EMAIL,
    });
    assert.deepEqual(calls.contexts, ["?source=lookup"]);
    assert.equal(
      await page.locator("[data-lookup-form-panel]").isVisible(),
      false,
    );
    assert.equal(await activeId(page), "order-lookup-result-title");
    assert.equal(
      await page.getByLabel("Email used at checkout").inputValue(),
      "",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "Look up a different order" })
        .isVisible(),
      true,
    );
    await snap(page, "result");
    await page.close();
  },
);

domTest(
  "an unknown order or wrong email shows one generic message and keeps the fields",
  async () => {
    const page = await browser.newPage();
    await open(page, {
      lookup: () => ({
        status: 404,
        body: { error: { code: "ORDER_NOT_FOUND", message: LOOKUP_NOT_FOUND } },
      }),
    });
    await fill(page);
    await submit(page);
    const error = page.locator("[data-lookup-error]");
    await error.waitFor();
    assert.equal((await error.textContent())?.trim(), LOOKUP_NOT_FOUND);
    assert.equal(
      await page.evaluate(() =>
        document.activeElement?.hasAttribute("data-lookup-error"),
      ),
      true,
    );
    assert.equal(await page.getByLabel("Order number").inputValue(), REFERENCE);
    assert.equal(
      await page.getByLabel("Email used at checkout").inputValue(),
      EMAIL,
    );
    assert.equal(
      await page.getByRole("button", { name: "Find my order" }).isEnabled(),
      true,
    );
    assert.equal(
      await page.locator("[data-lookup-result-panel]").isVisible(),
      false,
    );
    // The live region is filled after the focus move, so wait for the final text.
    await page
      .locator("[data-lookup-status]")
      .filter({ hasText: /couldn't find that order/ })
      .waitFor();
    await snap(page, "not-found");
    await page.close();
  },
);

domTest(
  "rate limiting explains when to retry and never claims a result",
  async () => {
    const page = await browser.newPage();
    await open(page, {
      lookup: () => ({
        status: 429,
        headers: { "Retry-After": "300" },
        body: { error: { code: "PICKUP_RATE_LIMITED", message: "slow down" } },
      }),
    });
    await fill(page);
    await submit(page);
    const error = page.locator("[data-lookup-error]");
    await error.waitFor();
    assert.match(
      (await error.textContent()) ?? "",
      /Too many attempts\. Please wait about 5 minutes and try again\./,
    );
    assert.equal(
      await page.locator("[data-lookup-result-panel]").isVisible(),
      false,
    );
    await page.close();
  },
);

domTest(
  "validation errors are field-level, announced, and focus the first problem",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page);
    await submit(page);
    assert.equal(calls.lookups.length, 0);
    assert.equal(await activeId(page), "order-lookup-reference");
    assert.equal(
      await page
        .locator("#order-lookup-reference")
        .getAttribute("aria-invalid"),
      "true",
    );
    assert.equal(
      await page.locator("#order-lookup-email").getAttribute("aria-invalid"),
      "true",
    );
    assert.match(
      (await page.locator("#order-lookup-reference-error").textContent()) ?? "",
      /Enter the order number/,
    );
    await page
      .getByText("Two fields need attention.", { exact: true })
      .waitFor({ state: "attached" });
    await fill(page, "zz", "not an email");
    await submit(page);
    assert.match(
      (await page.locator("#order-lookup-reference-error").textContent()) ?? "",
      /8 letters and numbers/,
    );
    assert.match(
      (await page.locator("#order-lookup-email-error").textContent()) ?? "",
      /full email address/,
    );
    assert.equal(calls.lookups.length, 0);
    await page.getByLabel("Order number").fill(REFERENCE);
    assert.equal(
      await page
        .locator("#order-lookup-reference")
        .getAttribute("aria-invalid"),
      null,
    );
    await snap(page, "validation");
    await page.close();
  },
);

domTest(
  "Look up a different order clears the grant and resets to the form",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page);
    await fill(page);
    await submit(page);
    await page.locator("[data-pickup-content] .pickup-card").first().waitFor();
    await page
      .getByRole("button", { name: "Look up a different order" })
      .click();
    await page.getByLabel("Order number").waitFor();
    assert.equal(calls.clears, 1);
    assert.equal(await activeId(page), "order-lookup-reference");
    assert.equal(
      await page.locator("[data-lookup-result-panel]").isVisible(),
      false,
    );
    assert.equal(await page.locator("[data-pickup-content]").count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    await page.close();
  },
);

domTest(
  "reloading during the grant returns to the same order without asking again",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page);
    await fill(page);
    await submit(page);
    await page.locator("[data-pickup-content] .pickup-card").first().waitFor();
    await page.reload();
    await page.locator("[data-pickup-content] .pickup-card").first().waitFor();
    assert.equal(calls.lookups.length, 1);
    assert.equal(calls.contexts.at(-1), "?source=lookup");
    await page.close();
  },
);

domTest("an expired lookup explains itself in this page's words", async () => {
  const page = await browser.newPage();
  await open(page, {
    contextFor: () => ({
      status: 401,
      body: { error: { code: "PICKUP_ACCESS_REQUIRED", message: "x" } },
    }),
  });
  await fill(page);
  await submit(page);
  await page
    .getByText("This lookup has ended.", { exact: false })
    .first()
    .waitFor();
  assert.equal(
    await page.getByText("same browser", { exact: false }).count(),
    0,
  );
  await page.close();
});

domTest(
  "members open Your orders with the member credential and can still look up a guest order",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page, {}, { member: true });
    await page.getByRole("heading", { name: "Your orders" }).waitFor();
    await page
      .locator("[data-lookup-member-host] .pickup-card")
      .first()
      .waitFor();
    assert.deepEqual(calls.contexts, ["?source=member"]);
    await page.getByRole("heading", { name: "Ordered as a guest?" }).waitFor();
    await snap(page, "member");
    await fill(page);
    await submit(page);
    await page
      .locator("[data-lookup-result-host] .pickup-card")
      .first()
      .waitFor();
    assert.equal(calls.contexts.at(-1), "?source=lookup");
    assert.equal(
      await page.locator("[data-lookup-member-panel]").isVisible(),
      false,
    );
    await page
      .getByRole("button", { name: "Look up a different order" })
      .click();
    await page
      .locator("[data-lookup-member-host] .pickup-card")
      .first()
      .waitFor();
    assert.equal(calls.contexts.at(-1), "?source=member");
    await page.close();
  },
);

// ---- Mobile layout and accessibility ----------------------------------------------------

function layoutAudit(): string[] {
  const out: string[] = [];
  const visible = (el: Element) => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const box = el.getBoundingClientRect();
    return box.width >= 1 && box.height >= 1 && !el.closest("[hidden]");
  };
  const name = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}`;
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1)
    out.push(
      `page overflows: ${document.documentElement.scrollWidth} > ${width}`,
    );
  const controls = [
    ...document.querySelectorAll(
      "main input:not([type=hidden]), main select, main button, main a",
    ),
  ].filter(
    (el) =>
      visible(el) &&
      // Links inside running text wrap across lines, so their boxes legitimately span each other.
      (el.tagName !== "A" || getComputedStyle(el).display !== "inline"),
  );
  const boxes = controls.map((el) => el.getBoundingClientRect());
  for (let i = 0; i < controls.length; i++) {
    const a = controls[i]!;
    const r = boxes[i]!;
    if (r.right > width + 1 || r.left < -1)
      out.push(
        `${name(a)} is off-screen (${Math.round(r.left)}..${Math.round(r.right)})`,
      );
    const isField = a.tagName === "INPUT" || a.tagName === "SELECT";
    if (
      isField &&
      !["checkbox", "radio"].includes((a as HTMLInputElement).type)
    ) {
      if (r.height < 43.5)
        out.push(`${name(a)} is ${Math.round(r.height)}px tall`);
      if (parseFloat(getComputedStyle(a).fontSize) < 16)
        out.push(`${name(a)} font is under 16px`);
      const host = a.parentElement!.getBoundingClientRect();
      if (host.width > 200 && r.width < host.width * 0.9)
        out.push(
          `${name(a)} is squeezed to ${Math.round(r.width)}px of ${Math.round(host.width)}px`,
        );
    }
    if (a.tagName === "BUTTON" && r.height < 43.5)
      out.push(`${name(a)} is ${Math.round(r.height)}px tall`);
    for (let j = i + 1; j < controls.length; j++) {
      const b = controls[j]!;
      if (a.contains(b) || b.contains(a)) continue;
      const q = boxes[j]!;
      const w = Math.min(r.right, q.right) - Math.max(r.left, q.left);
      const h = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
      if (w > 3 && h > 3)
        out.push(
          `${name(a)} overlaps ${name(b)} (${Math.round(w)}x${Math.round(h)}px)`,
        );
    }
    if (a.tagName === "BUTTON") {
      const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? "";
        for (const word of text.trim().split(/\s+/)) {
          if (word.length < 6) continue;
          const range = document.createRange();
          const at = text.indexOf(word);
          range.setStart(n, at);
          range.setEnd(n, at + word.length);
          const tops = new Set(
            [...range.getClientRects()].map((q) => Math.round(q.top)),
          );
          if (tops.size > 1) out.push(`${name(a)} breaks "${word}" mid-word`);
        }
      }
    }
  }
  for (const heading of document.querySelectorAll(
    "main h1, main h2, main label",
  )) {
    if (!visible(heading)) continue;
    const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent ?? "";
      for (const word of text.trim().split(/\s+/)) {
        if (word.length < 5) continue;
        const range = document.createRange();
        const at = text.indexOf(word);
        range.setStart(n, at);
        range.setEnd(n, at + word.length);
        const tops = new Set(
          [...range.getClientRects()].map((q) => Math.round(q.top)),
        );
        if (tops.size > 1)
          out.push(
            `${heading.tagName.toLowerCase()} breaks "${word}" mid-word`,
          );
      }
    }
  }
  return [...new Set(out)];
}

const VIEWPORTS: [number, number][] = [
  [320, 700],
  [360, 740],
  [390, 844],
  [568, 320],
  [667, 375],
  [844, 390],
];

domTest(
  "mobile: every lookup state fits 320-390 portrait and landscape phones without overlap",
  { timeout: 240000 },
  async () => {
    const failures: string[] = [];
    for (const [width, height] of VIEWPORTS) {
      const page = await browser.newPage();
      const at = `@${width}x${height}`;
      await open(
        page,
        {
          lookup: (() => {
            let calls = 0;
            return () =>
              ++calls === 1
                ? {
                    status: 404,
                    body: {
                      error: {
                        code: "ORDER_NOT_FOUND",
                        message: LOOKUP_NOT_FOUND,
                      },
                    },
                  }
                : { status: 200, body: { found: true, orderCount: 1 } };
          })(),
        },
        { width, height },
      );
      await page.getByLabel("Order number").waitFor();
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`form ${at}: ${issue}`);
      await submit(page);
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`validation ${at}: ${issue}`);
      await fill(page);
      await submit(page);
      await page.locator("[data-lookup-error]").waitFor();
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`not-found ${at}: ${issue}`);
      await snap(page, `form-${width}x${height}`);
      await submit(page);
      await page
        .locator("[data-pickup-content] .pickup-card")
        .first()
        .waitFor();
      await page.locator(".sp-time").first().waitFor();
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`result ${at}: ${issue}`);
      await page.locator(".sp-time").first().click();
      await page.locator(".sp-summary").waitFor();
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`picked ${at}: ${issue}`);
      await snap(page, `result-${width}x${height}`);
      await page.close();
    }
    assert.deepEqual(failures, []);
  },
);

const booking = {
  id: "synthetic-booking",
  orderId: paidOrder.id,
  siteKey: publicSite.key,
  siteLabel: publicSite.label,
  timezone: publicSite.timezone,
  startsAt: "2026-12-21T19:00:00Z",
  endsAt: "2026-12-21T19:30:00Z",
  revision: 2,
  status: "scheduled",
  rescheduleCutoffHours: 1,
};
const withContext = (order: Record<string, unknown>) => ({
  contextFor: () => ({
    status: 200,
    body: { ...context, orders: [{ ...paidOrder, ...order }] },
  }),
});

domTest(
  "mobile: booked, withheld, empty, error and help states fit phones without overlap",
  { timeout: 360000 },
  async () => {
    const failures: string[] = [];
    const states: [string, Scenario, (page: Page) => Promise<void>][] = [
      [
        "booked",
        withContext({
          booking,
          instructions: "Synthetic arrival directions for the fixture.",
        }),
        async (page) => {
          await page
            .getByText("Current appointment", { exact: true })
            .waitFor();
          await page.locator(".sp-time").first().waitFor();
          await page.locator(".sp-time").first().click();
          await page.locator(".sp-summary").waitFor();
        },
      ],
      [
        "withheld",
        withContext({ booking, instructionsWithheld: true }),
        async (page) => {
          await page.getByText("Arrival directions are shown").waitFor();
          await page.locator(".sp-time").first().waitFor();
        },
      ],
      [
        "empty",
        { ...withContext({}), availability: { ...availability, slots: [] } },
        async (page) => {
          await page
            .getByText("No openings this week. Try next week.")
            .waitFor();
        },
      ],
      [
        "error",
        { ...withContext({}), availabilityStatus: 503 },
        async (page) => {
          await page.getByRole("button", { name: "Try again" }).waitFor();
          await page.getByRole("button", { name: "Request help" }).waitFor();
        },
      ],
      [
        "help",
        withContext({}),
        async (page) => {
          await page.locator(".sp-time").first().waitFor();
          await page
            .getByRole("button", { name: "Request pickup help", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Confirm help request" })
            .waitFor();
        },
      ],
      [
        "needs-help-sent",
        withContext({ helpRequested: true, canSchedule: false }),
        async (page) => {
          await page.getByText("Pickup help requested").waitFor();
        },
      ],
    ];
    for (const [width, height] of VIEWPORTS) {
      for (const [label, scenario, arrive] of states) {
        const page = await browser.newPage({ timezoneId: "Asia/Tokyo" });
        await open(page, scenario, { member: true, width, height });
        await page
          .locator("[data-lookup-member-host] .pickup-card")
          .first()
          .waitFor();
        await arrive(page);
        for (const issue of await page.evaluate(layoutAudit))
          failures.push(`${label} @${width}x${height}: ${issue}`);
        await snap(page, `${label}-${width}x${height}`);
        const text = await page.locator("main").innerText();
        assert.doesNotMatch(
          text,
          /UTC|GMT|\b[ECMP][SD]T\b|America\/|Asia\/|[+-]\d{2}:?\d{2}/,
          label,
        );
        await page.close();
      }
    }
    assert.deepEqual(failures, []);
  },
);

domTest(
  "mobile: the member view fits phones without overlap",
  { timeout: 120000 },
  async () => {
    const failures: string[] = [];
    for (const [width, height] of VIEWPORTS) {
      const page = await browser.newPage();
      await open(page, {}, { member: true, width, height });
      await page
        .locator("[data-lookup-member-host] .pickup-card")
        .first()
        .waitFor();
      await page.locator(".sp-time").first().waitFor();
      for (const issue of await page.evaluate(layoutAudit))
        failures.push(`member @${width}x${height}: ${issue}`);
      await snap(page, `member-${width}x${height}`);
      await page.close();
    }
    assert.deepEqual(failures, []);
  },
);

domTest(
  "a11y: form, error, result and member states have no serious axe violations",
  { timeout: 240000 },
  async () => {
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    const failures: string[] = [];
    const audit = async (page: Page, label: string) => {
      const axe = await new AxeBuilder({ page }).include("main").analyze();
      for (const v of axe.violations)
        if (v.impact === "serious" || v.impact === "critical")
          failures.push(
            `${label}: ${v.id} x${v.nodes.length} (${v.nodes[0]?.target.join(" ")})`,
          );
    };
    for (const width of [390, 1280]) {
      const page = await (await browser.newContext()).newPage();
      await open(
        page,
        {
          lookup: (() => {
            let calls = 0;
            return () =>
              ++calls === 1
                ? {
                    status: 404,
                    body: {
                      error: {
                        code: "ORDER_NOT_FOUND",
                        message: LOOKUP_NOT_FOUND,
                      },
                    },
                  }
                : { status: 200, body: { found: true, orderCount: 1 } };
          })(),
        },
        { width, height: 900 },
      );
      await page.getByLabel("Order number").waitFor();
      await audit(page, `form@${width}`);
      await submit(page);
      await audit(page, `invalid@${width}`);
      await fill(page);
      await submit(page);
      await page.locator("[data-lookup-error]").waitFor();
      await audit(page, `not-found@${width}`);
      await submit(page);
      await page
        .locator("[data-pickup-content] .pickup-card")
        .first()
        .waitFor();
      await audit(page, `result@${width}`);
      await page.close();
      const member = await (await browser.newContext()).newPage();
      await open(member, {}, { member: true, width, height: 900 });
      await member
        .locator("[data-lookup-member-host] .pickup-card")
        .first()
        .waitFor();
      await audit(member, `member@${width}`);
      await member.close();
    }
    assert.deepEqual(failures, []);
  },
);

domTest(
  "keyboard: Tab order reaches the fields then the submit button, and Enter submits",
  async () => {
    const page = await browser.newPage();
    const calls = await open(page, {}, { width: 390, height: 844 });
    await page.getByLabel("Order number").focus();
    await page.keyboard.type(REFERENCE);
    await page.keyboard.press("Tab");
    assert.equal(await activeId(page), "order-lookup-email");
    await page.keyboard.type(EMAIL);
    await page.keyboard.press("Enter");
    await page.locator("[data-pickup-content] .pickup-card").first().waitFor();
    assert.equal(calls.lookups.length, 1);
    await page.close();
  },
);

domTest(
  "the header Find my order link fits desktop widths and opens from the phone menu",
  { timeout: 120000 },
  async () => {
    for (const width of [941, 1024, 1100, 1280, 1440]) {
      const page = await browser.newPage();
      await open(page, {}, { width, height: 800 });
      const link = page.locator(".site-header .header-find-order");
      await link.waitFor({ state: "attached" });
      const issues = await page.evaluate(() => {
        const out: string[] = [];
        const header = document.querySelector(".site-header")!;
        if (document.documentElement.scrollWidth > innerWidth + 1)
          out.push("page overflows");
        const boxes = [
          ...header.querySelectorAll(
            ".brand, .site-nav a, .site-header-controls > *, .header-call, .header-cart",
          ),
        ]
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map(
            (el) =>
              [
                el.className || el.textContent,
                el.getBoundingClientRect(),
              ] as const,
          );
        for (let i = 0; i < boxes.length; i++)
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i]![1];
            const b = boxes[j]![1];
            if (
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 3 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3
            )
              out.push(`${boxes[i]![0]} overlaps ${boxes[j]![0]}`);
          }
        return out;
      });
      assert.deepEqual(issues, [], `header @${width}`);
      // Between the phone menu and 1100px the header has no room, so the footer carries the link.
      assert.equal(await link.isVisible(), width >= 1100);
      if (width >= 1100) assert.ok((await link.boundingBox())!.height >= 44);
      await snap(page, `header-${width}`);
      await page.close();
    }
    const page = await browser.newPage();
    await open(page, {}, { width: 390, height: 844 });
    const link = page.locator(".site-header .header-find-order");
    assert.equal(await link.isVisible(), false);
    await page.getByRole("button", { name: "Menu" }).click();
    await link.waitFor();
    assert.ok((await link.boundingBox())!.height >= 44);
    await snap(page, "header-menu-390");
    await page.close();
  },
);
