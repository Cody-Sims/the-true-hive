import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import {
  batchStatusView,
  cureReadiness,
  curingQueue,
  formatCureDate,
} from "../../src/components/admin/batches.ts";

const root = new URL("../../", import.meta.url);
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
    if (file.pathname.endsWith("/server/inventory/maker.ts"))
      return inline(
        "export async function getMakerWorkspace(){return globalThis.__batchesWorkspace}",
      );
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
const load = async (path: string) =>
  (await import(await moduleUrl(new URL(path, root)))).default;
const batchesView = await load("src/components/admin/BatchesView.astro");
const assistantView = await load("src/components/admin/AssistantView.astro");
const makerPage = await load("src/components/admin/MakerPage.astro");

const TODAY = "2026-12-18";
const output = (key: string, label: string, remaining: number) => ({
  variantKey: key,
  label,
  quantity: remaining,
  remaining,
});
const batch = (
  id: string,
  code: string,
  curingStatus: string,
  cureTargetDate: string | null,
  extra: Record<string, unknown> = {},
) => ({
  id,
  code,
  productKey: "the-true-soap",
  productTitle: "The True Soap",
  locationKey: "studio",
  loaves: 2,
  totalUnits: 20,
  curingStatus,
  cureTargetDate,
  revision: 1,
  outputs:
    curingStatus === "curing"
      ? [output("the-true-soap-bar", "4 oz Bar", 20)]
      : [],
  ...extra,
});
const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

const base = {
  supplies: [],
  variants: [
    {
      key: "the-true-soap-bar",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Bar",
      sku: "T",
      recipeBarEquivalent: 1,
    },
  ],
  products: [
    { key: "the-true-soap", title: "The True Soap" },
    { key: "coconut-delight", title: "Coconut Delight" },
  ],
  locations: [{ key: "studio", name: "Studio" }],
  recipes: [
    {
      productKey: "the-true-soap",
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      revision: 1,
      notes: "",
      ingredients: [],
      capacity: { maxLoaves: 8, maxBars: 80, limitingSupplyKey: null },
    },
  ],
  sales: [],
};

async function render(component: unknown, props: Record<string, unknown>) {
  const container = await AstroContainer.create();
  return (
    await container.renderToString(component as never, { props })
  ).replace(/\s+/g, " ");
}

test("curing readiness is human, dated in the store day and urgent first", () => {
  assert.equal(cureReadiness("2026-12-15", TODAY).label, "Overdue by 3 days");
  assert.equal(cureReadiness("2026-12-17", TODAY).label, "Overdue by 1 day");
  assert.equal(cureReadiness(TODAY, TODAY).label, "Ready today");
  assert.equal(cureReadiness("2026-12-20", TODAY).label, "Ready in 2 days");
  assert.equal(cureReadiness(null, TODAY).label, "No ready date set");
  assert.equal(formatCureDate("2026-12-30", TODAY), "Dec 30");
  assert.equal(formatCureDate("2027-01-02", TODAY), "Jan 2, 2027");
  const order = curingQueue(
    [
      batch("a", "NODATE", "curing", null),
      batch("b", "LATER", "curing", "2027-01-05"),
      batch("c", "OLD", "curing", "2026-12-01"),
      batch("d", "SOON", "curing", "2026-12-19"),
    ],
    TODAY,
  ).map((item) => item.batch.code);
  assert.deepEqual(order, ["OLD", "SOON", "LATER", "NODATE"]);
  for (const raw of ["released", "immediate", "not_applicable", "curing"])
    assert.doesNotMatch(batchStatusView(raw).label, /_|^[a-z]/);
});

test("batches view collapses the queue, opens only a due batch and never prefills a release", async () => {
  const html = await render(batchesView, {
    today: TODAY,
    state: {
      ...base,
      batches: [
        batch(uuid(1), "LATER-1", "curing", "2027-01-05"),
        batch(uuid(2), "OVERDUE-1", "curing", "2026-12-10"),
        batch(uuid(3), "DONE-1", "released", null),
      ],
    },
  });
  const details = [
    ...html.matchAll(/<details[^>]*data-curing-batch[^>]*>/g),
  ].map((m) => m[0]);
  assert.equal(details.length, 2);
  assert.match(details[0]!, /id="batch-00000002/);
  assert.match(details[0]!, /\bopen\b/);
  assert.doesNotMatch(details[1]!, /\bopen\b/);
  assert.match(html, /Overdue by 8 days/);
  assert.match(html, /Ready in 18 days/);
  assert.match(html, /Released from curing/);
  assert.doesNotMatch(
    html.replace(/<[^>]+>/g, " "),
    /\b(released|not_applicable)\b/,
    "no raw status token is visible",
  );
  const release = /name="release"[^>]*>/.exec(html)![0];
  assert.doesNotMatch(release, /value=/);
  assert.doesNotMatch(html, /value="Cure complete/);
  assert.match(
    html,
    /data-release-submit[^>]*disabled|disabled[^>]*data-release-submit/,
  );
  // The recent list repeats a curing batch without a second anchor.
  assert.equal(html.split(`id="batch-${uuid(1)}"`).length - 1, 1);
  assert.equal(html.split(`id="batch-${uuid(3)}"`).length - 1, 1);
});

test("with no batch due, every queue entry starts collapsed", async () => {
  const html = await render(batchesView, {
    today: TODAY,
    state: {
      ...base,
      batches: [batch(uuid(1), "LATER-1", "curing", "2027-01-05")],
    },
  });
  assert.doesNotMatch(
    html.match(/<details[^>]*data-curing-batch[^>]*>/)![0],
    /\bopen\b/,
  );
  assert.doesNotMatch(html, /data-curing-due/);
});

test("log form explains defaults, marks yield read-only and disables recipe-less products", async () => {
  const html = await render(batchesView, {
    today: TODAY,
    state: { ...base, batches: [] },
  });
  assert.match(html, /<option[^>]*value="coconut-delight"[^>]*disabled[^>]*>/);
  assert.match(html, /Coconut Delight \(no recipe\)/);
  assert.match(
    html,
    /href="\/inventory\/products\/coconut-delight#maker-recipe-title"/,
  );
  assert.match(html, /<option[^>]*value="the-true-soap"[^>]*selected/);
  const yieldInput = /<input[^>]*name="yield"[^>]*>/.exec(html)![0];
  assert.match(yieldInput, /readonly/);
  assert.match(yieldInput, /aria-readonly="true"/);
  assert.match(html, /Starts at 10 loaves/);
  assert.match(html, /Set by the recipe/);
  const confirm = /<button[^>]*data-confirm-batch[^>]*>/.exec(html)![0];
  assert.match(confirm, /disabled/);
  assert.match(confirm, /aria-describedby="batch-confirm-reason"/);
  assert.match(
    html,
    /id="batch-confirm-reason"[^>]*>\s*Confirm unlocks after you preview/,
  );
  assert.ok(
    html.indexOf("Preview deductions") <
      html.indexOf("Confirm &amp; record batch"),
    "preview comes before confirm",
  );
});

test("with no recipe at all the form is blocked and says how to continue", async () => {
  const html = await render(batchesView, {
    today: TODAY,
    state: { ...base, recipes: [], batches: [] },
  });
  assert.match(html, /Add a recipe before logging a batch/);
  assert.match(html, /<fieldset[^>]*batches-fieldset[^>]*disabled/);
});

test("recent batches cap at ten and fold the rest into a disclosure", async () => {
  const batches = Array.from({ length: 13 }, (_, i) =>
    batch(uuid(i + 1), `B-${i + 1}`, "released", null, {
      createdAt: "2026-12-10T15:00:00.000Z",
    }),
  );
  const html = await render(batchesView, {
    today: TODAY,
    state: { ...base, batches },
  });
  assert.match(html, /Show 3 older batches/);
  assert.match(html, /Poured Dec 10, 10:00 AM/);
  const outside = html.slice(0, html.indexOf('class="batches-older"'));
  assert.equal(outside.match(/data-recent-batch(?!es)/g)?.length, 10);
});

test("AI entry is honest when AI is off and normal when it is on", async () => {
  const off = await render(assistantView, { aiEnabled: false });
  assert.match(off, /<fieldset[^>]*disabled/);
  assert.match(off, /AI entry is turned off/);
  assert.match(
    off,
    /data-assistant-manual[^>]*href="\/inventory\/batches"|href="\/inventory\/batches"[^>]*data-assistant-manual/,
  );
  const submit = /<button[^>]*type="submit"[^>]*>/.exec(off)![0];
  assert.match(submit, /disabled/);
  assert.match(submit, /aria-describedby="assistant-disabled-reason"/);
  assert.match(off, /id="assistant-disabled-reason"/);
  assert.match(off, /Describe a batch or new soap/);
  assert.match(off, /<option value="product">New soap<\/option>/);
  assert.doesNotMatch(off, /New soap recipe/);

  const on = await render(assistantView, { aiEnabled: true });
  assert.doesNotMatch(on, /<fieldset[^>]*disabled/);
  assert.doesNotMatch(on, /data-assistant-manual|assistant-disabled-reason/);
  assert.doesNotMatch(
    /<button[^>]*type="submit"[^>]*>/.exec(on)![0],
    /disabled/,
  );
});

test("batches and AI entry pages emit no nonce-less inline script and ship their client code in the bundled script", async () => {
  (globalThis as { __batchesWorkspace?: unknown }).__batchesWorkspace = {
    ...base,
    batches: [batch(uuid(2), "OVERDUE-1", "curing", "2026-12-10")],
  };
  for (const [view, path] of [
    ["batches", "/inventory/batches"],
    ["assistant", "/inventory/assistant"],
  ] as const) {
    const container = await AstroContainer.create();
    const html = await (
      await container.renderToResponse(makerPage as never, {
        props: { view },
        request: new Request(
          new URL(path, "https://inventory.example.invalid"),
        ),
        locals: {
          nonce: "page-nonce",
          admin: { uid: "uid", actorId: "actor" },
          csrfToken: "csrf",
        },
      })
    ).text();
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]!);
    assert.ok(scripts.length > 0, `${view} renders scripts`);
    for (const attrs of scripts) {
      if (/type="application\/json"/.test(attrs) || /\bsrc=/.test(attrs))
        continue;
      assert.match(
        attrs,
        /nonce="page-nonce"/,
        `${view}: inline script ${attrs}`,
      );
    }
  }
  // Astro inlines small import-free bundles without the nonce, so the batches
  // client must not be a script of its own.
  for (const file of [
    "BatchesView",
    "AssistantView",
    "BatchRecentRow",
    "OperatorHome",
    "HomeTile",
  ])
    assert.doesNotMatch(
      await readFile(
        new URL(`src/components/admin/${file}.astro`, root),
        "utf8",
      ),
      /<script\b/,
      `${file} must not declare its own script`,
    );
  assert.match(
    await readFile(
      new URL("src/components/admin/MakerPanel.astro", root),
      "utf8",
    ),
    /<script>[\s\S]*client\/maker\.ts[\s\S]*client\/workspace-batches\.ts[\s\S]*<\/script>/,
  );
});

const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
domTest(
  "batches page stacks actions on phones, puts a due curing queue first and keeps release explicit",
  async () => {
    const { chromium } = await import("@playwright/test");
    const AxeBuilder = (await import("@axe-core/playwright")).default;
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
        "inventory-batches",
      ].map((name) =>
        readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
      ),
    );
    const protoCss = await readFile(
      new URL("prototypes/two-tier-inventory/styles.css", root),
      "utf8",
    );
    const makerCss = (
      await readFile(new URL("src/styles/maker.css", root), "utf8")
    ).replace(/^@import.*$/m, protoCss);
    const inner = await render(batchesView, {
      today: TODAY,
      state: {
        ...base,
        batches: [batch(uuid(2), "OVERDUE-1", "curing", "2026-12-10")],
      },
    });
    const clientSource = stripTypeScriptTypes(
      await readFile(new URL("src/client/workspace-batches.ts", root), "utf8"),
      { mode: "transform" },
    );
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Batches</title><style>${makerCss}\n${sheets.join("\n")}\n${collectedCss.join("\n")}</style></head><body class="admin-app admin-inventory inventory-themed"><main id="main"><h1>Batches</h1><section class="maker-workspace">${inner}</section></main></body></html>`;
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({
        viewport: { width: 390, height: 900 },
      });
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load" });
      await page.addScriptTag({ content: clientSource, type: "module" });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        "no horizontal overflow at 390px",
      );
      const queueTop = await page
        .locator("#curing-queue")
        .evaluate((el) => el.getBoundingClientRect().top);
      const formTop = await page
        .locator("form[data-maker-form=batch]")
        .evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(queueTop < formTop, "due curing queue comes first on phones");
      const preview = await page
        .getByRole("button", { name: "Preview deductions" })
        .boundingBox();
      const confirm = await page
        .getByRole("button", { name: /Confirm & record batch/ })
        .boundingBox();
      assert.ok(preview && confirm);
      assert.ok(confirm.y > preview.y, "buttons stack");
      assert.ok(preview.width > 300 && confirm.width > 300, "full width");
      assert.ok(preview.height >= 44 && confirm.height >= 44);

      const submit = page.locator("[data-release-submit]");
      assert.equal(await submit.isDisabled(), true);
      assert.equal(
        await page
          .locator("[data-curing-batch]")
          .evaluate((el) => (el as HTMLDetailsElement).open),
        true,
        "the overdue batch starts open",
      );
      await page.getByRole("button", { name: "Release all 20" }).click();
      assert.equal(
        await page.locator('input[name="release"]').inputValue(),
        "20",
        "Release all fills the units",
      );
      assert.equal(await submit.isDisabled(), true, "reason is still required");
      await page.getByLabel("Release reason").fill("Cure verified by hand");
      assert.equal(await submit.isDisabled(), false);
      const fills = await page.evaluate(() => {
        const style = (selector: string) => {
          const css = getComputedStyle(
            document.querySelector(selector) as HTMLElement,
          );
          return `${css.backgroundColor}|${css.borderTopStyle}`;
        };
        return [style('input[name="loaves"]'), style('input[name="yield"]')];
      });
      assert.notEqual(fills[0], fills[1], "read-only yield looks different");

      const axe = await new AxeBuilder({ page }).include("main").analyze();
      assert.deepEqual(
        axe.violations.map((x) => `${x.id}: ${x.help}`),
        [],
      );
      await context.close();
    } finally {
      await browser.close();
    }
  },
);
