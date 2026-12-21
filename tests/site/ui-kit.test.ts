import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  dayHeading,
  dayKey,
  formatStamp,
  itemsSummary,
  pluralize,
  relativeTime,
  shortOrderId,
} from "../../src/components/admin/presentation.ts";
import {
  ORDER_STATE_CHIPS,
  ORDER_STATES,
  disputeStateView,
  orderStateView,
  parseOrderStateFilter,
  reconciliationView,
} from "../../src/domain/order-states.ts";
import {
  MOVEMENT_TYPES,
  deltaView,
  resolveMovementType,
} from "../../src/domain/movement-types.ts";
import {
  safeReturnTo,
  withReturnTo,
} from "../../src/server/admin/return-to.ts";
import { render, styles } from "./barcode-test-helper.ts";
import type { Browser } from "@playwright/test";

const NOW = "2026-12-19T04:00:00.000Z"; // Dec 18, 11:00 PM in the store zone

test("timestamps are formatted in the store time zone and never throw", () => {
  assert.equal(
    formatStamp("2026-12-19T02:23:00Z", undefined, NOW),
    "Dec 18, 9:23 PM",
  );
  assert.equal(
    formatStamp("2026-12-18T17:05:00Z", "UTC", NOW),
    "Dec 18, 5:05 PM",
  );
  assert.equal(
    formatStamp("2026-12-18T05:00:00Z", undefined, NOW),
    "Dec 18, 12:00 AM",
  );
  assert.equal(
    formatStamp("2025-12-18T17:00:00Z", undefined, NOW),
    "Dec 18, 2025, 12:00 PM",
  );
  // UTC says Dec 19 but the store is still on Dec 18
  assert.equal(dayKey("2026-12-19T03:59:00Z"), "2026-12-18");
  assert.equal(dayKey("2026-12-19T05:00:00Z"), "2026-12-19");
  assert.equal(
    dayHeading("2026-12-18T15:00:00Z", undefined, NOW),
    "Fri, Dec 18",
  );
  for (const bad of ["", "not a date", null, undefined, 42, {}]) {
    assert.equal(formatStamp(bad), "Unknown time");
    assert.equal(dayHeading(bad), "Unknown time");
    assert.equal(dayKey(bad), "");
    assert.equal(relativeTime(bad, NOW), "");
  }
  assert.equal(
    formatStamp("2026-12-18T17:00:00Z", "Not/AZone", NOW),
    "Dec 18, 5:00 PM",
  );
});

test("relativeTime uses store calendar days", () => {
  assert.equal(relativeTime("2026-12-19T03:59:40Z", NOW), "Just now");
  assert.equal(relativeTime("2026-12-19T03:15:00Z", NOW), "45 min ago");
  assert.equal(relativeTime("2026-12-19T00:00:00Z", NOW), "4 h ago");
  assert.equal(relativeTime("2026-12-18T10:00:00Z", NOW), "18 h ago");
  assert.equal(relativeTime("2026-12-17T20:00:00Z", NOW), "Yesterday");
  assert.equal(relativeTime("2026-12-12T20:00:00Z", NOW), "Dec 12");
  assert.equal(relativeTime("2026-12-19T04:30:00Z", NOW), "in 30 min");
});

test("order ids, pluralize and item summaries", () => {
  assert.equal(
    shortOrderId("a1b2c3d4-0000-4000-8000-000000000000"),
    "#A1B2C3D4",
  );
  assert.equal(shortOrderId(""), "#UNKNOWN");
  assert.equal(shortOrderId(null), "#UNKNOWN");
  assert.equal(pluralize(1, "unit"), "1 unit");
  assert.equal(pluralize(2, "unit"), "2 units");
  assert.equal(pluralize(2, "box", "boxes"), "2 boxes");
  const lines = [
    { title: "The True Soap", quantity: 2 },
    { title: "Honey", quantity: 1 },
    { title: "Candle", quantity: 3 },
  ];
  assert.equal(itemsSummary(lines), "2x The True Soap, 1x Honey +1 more");
  assert.equal(itemsSummary(lines, 3), "2x The True Soap, 1x Honey, 3x Candle");
  assert.equal(itemsSummary(lines.slice(0, 1)), "2x The True Soap");
  assert.equal(itemsSummary([]), "No items");
  assert.equal(itemsSummary(undefined), "No items");
});

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

test("every order state has a distinct view", () => {
  assert.equal(ORDER_STATES.length, 9);
  const labels = new Set<string>();
  for (const state of ORDER_STATES) {
    const view = orderStateView(state);
    assert.ok(view.label && view.summary && view.icon, state);
    assert.doesNotMatch(view.label, /_/);
    labels.add(view.label);
  }
  assert.equal(labels.size, 9);
  assert.equal(orderStateView("paid").label, "Paid · ready for pickup");
  assert.equal(orderStateView("partially_refunded").label, "Partly refunded");
  assert.equal(orderStateView("reconciliation_required").label, "Needs review");
  assert.equal(orderStateView("brand_new_state").label, "Brand new state");
  assert.equal(orderStateView("brand_new_state").tone, "neutral");
  assert.equal(orderStateView(null).label, "Unknown");
  for (const state of ["needs_response", "under_review", "won", "lost"])
    assert.doesNotMatch(disputeStateView(state).label, /_/);
  assert.equal(disputeStateView("needs_response").tone, "bad");
  assert.equal(reconciliationView().tone, "bad");
  assert.deepEqual(
    ORDER_STATE_CHIPS.slice(0, 2).map((chip) => chip.key),
    ["", "attention"],
  );
  assert.equal(parseOrderStateFilter("attention"), "attention");
  assert.equal(parseOrderStateFilter("paid"), "paid");
  assert.equal(parseOrderStateFilter("nope"), null);
});

test("movement types resolve from one source and unknown types stay visible", () => {
  assert.equal(MOVEMENT_TYPES.length, 8);
  assert.equal(resolveMovementType("order_pickup").label, "Order pickup");
  assert.equal(resolveMovementType("").key, "adjustment");
  assert.equal(resolveMovementType(undefined).label, "Adjustment");
  const unknown = resolveMovementType("supplier_return");
  assert.deepEqual(
    [unknown.key, unknown.label, unknown.known],
    ["supplier_return", "Supplier return", false],
  );
  const tone = (key: string) => resolveMovementType(key).tone;
  assert.notEqual(tone("order_pickup"), tone("stand_sale"));
  assert.notEqual(tone("gifted_sample"), tone("adjustment"));
  assert.equal(new Set(MOVEMENT_TYPES.map((type) => type.chipLabel)).size, 8);
});

test("delta chips use a true minus, singular units and an accessible name", () => {
  assert.deepEqual(
    [deltaView(-1).text, deltaView(-1).sign, deltaView(-1).accessibleLabel],
    ["\u22121 unit", "out", "decrease of 1 unit"],
  );
  assert.equal(deltaView(12).text, "+12 units");
  assert.equal(deltaView(2).accessibleLabel, "increase of 2 units");
  assert.equal(deltaView(0).sign, "none");
  assert.equal(deltaView(Number.NaN).text, "0 units");
  assert.equal(deltaView(-3, "g", "g").text, "\u22123 g");
});

test("safeReturnTo only accepts same-origin /inventory/ paths", () => {
  const fallback = "/inventory/orders";
  assert.equal(
    safeReturnTo("/inventory/orders?state=paid&offset=20", fallback),
    "/inventory/orders?state=paid&offset=20",
  );
  assert.equal(
    safeReturnTo("/inventory/history#top", fallback),
    "/inventory/history#top",
  );
  for (const bad of [
    "//evil.example/inventory/x",
    "/inventory//evil.example",
    "https://evil.example/inventory/x",
    "javascript:alert(1)",
    "/inventory\\evil",
    "/inventory/x\r\nSet-Cookie: a=b",
    "/inventory/x\nfoo",
    "/inventory/%2e%2e/admin",
    "/inventory/%2F%2Fevil",
    "/inventory/x?next=%0d%0aX",
    "/inventory/../login",
    "/inventory/./x",
    "/inventory/login",
    "/inventory",
    "/api/admin/orders",
    "/orders",
    "/inventoryx/orders",
    " /inventory/orders",
    `/inventory/${"a".repeat(2100)}`,
    "",
    null,
    undefined,
    42,
    ["/inventory/orders"],
  ])
    assert.equal(safeReturnTo(bad, fallback), fallback, String(bad));
});

test("withReturnTo encodes the current page, avoids nesting and rejects bad input", () => {
  const link = withReturnTo(
    "/inventory/orders/abc?x=1",
    "/inventory/history?search=a%20b&returnTo=%2Finventory%2Fold",
  );
  const url = new URL(link, "https://example.test");
  assert.equal(url.pathname, "/inventory/orders/abc");
  assert.equal(url.searchParams.get("x"), "1");
  assert.equal(
    url.searchParams.get("returnTo"),
    "/inventory/history?search=a+b",
  );
  assert.equal(
    safeReturnTo(url.searchParams.get("returnTo"), "/x"),
    "/inventory/history?search=a+b",
  );
  assert.equal(
    withReturnTo("/inventory/orders/abc#facts", "/inventory/history"),
    "/inventory/orders/abc?returnTo=%2Finventory%2Fhistory#facts",
  );
  assert.equal(
    withReturnTo("/inventory/orders/abc", "//evil.example"),
    "/inventory/orders/abc",
  );
  assert.equal(
    withReturnTo("//evil.example", "/inventory/history"),
    "//evil.example",
  );
  assert.equal(
    withReturnTo("https://evil.example", "/inventory/history"),
    "https://evil.example",
  );
});

test("OrderStatusBadge renders icon, text, tone and keeps the state token", async () => {
  const html = await render("src/components/admin/OrderStatusBadge.astro", {
    state: "paid",
    dispute: "needs_response",
    reconciliation: true,
  });
  assert.match(html, /data-order-state="paid"/);
  assert.match(
    html,
    /data-tone="ok"[^>]*data-order-state="paid"|data-order-state="paid"/,
  );
  assert.match(html, /Paid · ready for pickup/);
  assert.match(html, /data-order-list-dispute="needs_response"/);
  assert.match(html, /Dispute · respond/);
  assert.match(html, /data-order-list-reconciliation/);
  assert.match(html, /Needs review/);
  assert.equal((html.match(/<svg[^>]*aria-hidden="true"/g) ?? []).length, 3);
  const review = await render("src/components/admin/OrderStatusBadge.astro", {
    state: "reconciliation_required",
    reconciliation: true,
  });
  assert.equal((review.match(/Needs review/g) ?? []).length, 1);
  assert.doesNotMatch(
    review,
    /reconciliation_required<|>reconciliation_required/,
  );
});

test("LedgerRow shows friendly labels and keeps raw ids inside details", async () => {
  const html = await render("src/components/admin/LedgerRow.astro", {
    title: "the-true-soap-4oz",
    eyebrow: "Counted stock / studio-main",
    typeKey: "order_pickup",
    delta: -1,
    before: 20,
    after: 19,
    reason: '<img src=x onerror="bad()"> Order pickup',
    actor: "Maker",
    at: "2026-12-19T02:23:00.000Z",
    now: NOW,
    source: { label: "Order #A1B2C3D4", href: "/inventory/orders/a1b2c3d4" },
    operationId: "11111111-1111-4111-8111-111111111111",
    ids: [{ label: "Actor", value: "operator:maker" }],
  });
  assert.match(html, /data-sign="out"/);
  assert.match(html, /aria-label="decrease of 1 unit"/);
  assert.match(html, /\u22121 unit</);
  assert.match(
    html,
    /data-movement-type="order_pickup"[^>]*>\s*Order pickup\s*</,
  );
  assert.match(
    html,
    /datetime="2026-12-19T02:23:00.000Z" title="2026-12-19T02:23:00.000Z">\s*Dec 18, 9:23 PM\s*</,
  );
  assert.match(html, /by Maker/);
  assert.match(html, /href="\/inventory\/orders\/a1b2c3d4"/);
  assert.match(html, /20 → 19/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
  const [outside, details] = html.split(/<details/);
  assert.doesNotMatch(outside!, /11111111-1111|operator:maker/);
  assert.match(details!, /11111111-1111[\s\S]*operator:maker/);
  const unknown = await render("src/components/admin/LedgerRow.astro", {
    title: "Honey",
    typeKey: "supplier_return",
    delta: 5,
    at: "garbage",
  });
  assert.match(unknown, />\s*Supplier return\s*</);
  assert.match(unknown, /\+5 units/);
  assert.match(unknown, /Unknown time/);
  assert.doesNotMatch(unknown, /<details/);
});

test("RelatedRecords and ReadState render their copy options", async () => {
  const related = await render("src/components/admin/RelatedRecords.astro", {
    items: [
      {
        label: "Order",
        value: "#A1B2C3D4",
        href: "/inventory/orders/x",
        hint: "Paid",
      },
      { label: "Location", value: "Studio" },
    ],
  });
  assert.match(related, /<dl/);
  assert.match(related, /<dt>Order<\/dt>/);
  assert.match(
    related,
    /<a[^>]*href="\/inventory\/orders\/x"[^>]*>\s*#A1B2C3D4\s*</,
  );
  assert.match(related, />Paid</);
  assert.equal(
    await render("src/components/admin/RelatedRecords.astro", { items: [] }),
    "",
  );

  const empty = await render("src/components/admin/ReadState.astro", {
    empty: "No orders yet.",
  });
  assert.match(empty, /No orders yet\./);
  assert.doesNotMatch(empty, /substitute|quantities|<p[ >]/);
  const filtered = await render("src/components/admin/ReadState.astro", {
    empty: "No movements for these filters",
    emptyDetail: "Try a wider range.",
    clearHref: "/inventory/history",
  });
  assert.match(filtered, /Try a wider range\./);
  assert.match(filtered, /href="\/inventory\/history"[^>]*>\s*Clear filters/);
  const missing = await render("src/components/admin/ReadState.astro", {
    missing: true,
    body: "We couldn't find that order.",
    backHref: "/inventory/orders",
    backLabel: "Back to orders",
  });
  assert.match(missing, /Record not found/);
  assert.match(missing, /couldn&#39;t find that order/);
  assert.match(missing, /Back to orders/);
  const outage = await render("src/components/admin/ReadState.astro", {
    unavailable: true,
    emptyDetail: "ignored",
    clearHref: "/x",
  });
  assert.match(outage, /Unknown stock is not zero/);
  assert.doesNotMatch(outage, /ignored|Clear filters/);
});

test("ReadState tones by state, announces outages and always names the next action", async () => {
  const state = (props: Record<string, unknown>, url = "http://example.com/") =>
    render("src/components/admin/ReadState.astro", props, {
      request: new Request(url),
    });
  const empty = await state({ empty: "No orders yet." });
  assert.match(empty, /data-tone="neutral"[^>]*data-read-state="empty"/);
  assert.match(empty, /role="status"/);
  const outage = await state(
    { unavailable: true },
    "http://example.com/inventory/orders?state=paid&offset=20",
  );
  assert.match(outage, /data-tone="warn"/);
  assert.match(outage, /role="alert"/);
  assert.match(
    outage,
    /<a[^>]*href="\/inventory\/orders\?state=paid&amp;offset=20"[^>]*>\s*Try again\s*</,
  );
  const retry = await state({
    unavailable: true,
    retryHref: "/inventory/history",
    retryLabel: "Reload history",
  });
  assert.match(retry, /href="\/inventory\/history"[^>]*>\s*Reload history/);
  const missing = await state({ missing: true });
  assert.match(missing, /data-tone="bad"/);
  assert.match(missing, /role="status"/);
  assert.match(missing, /href="\/inventory\/"[^>]*>\s*Back to inventory/);
  const action = await state({
    empty: "No supplies yet.",
    actionHref: "/inventory/supplies/new",
    actionLabel: "Add a supply",
  });
  assert.match(
    action,
    /href="\/inventory\/supplies\/new"[^>]*>\s*Add a supply/,
  );
  assert.match(action, /class="inventory-btn"/);
});

test("StatusBadge renders every tone with an icon and text, and count chips are plain", async () => {
  for (const tone of ["ok", "info", "warn", "bad", "neutral"]) {
    const html = await render("src/components/admin/StatusBadge.astro", {
      tone,
      label: "Label",
    });
    assert.match(
      html,
      new RegExp(
        `class="inventory-badge"[^>]*data-tone="${tone}"|data-tone="${tone}"`,
      ),
    );
    assert.match(html, /<svg[^>]*aria-hidden="true"/);
    assert.match(html, />Label</);
  }
  const count = await render("src/components/admin/StatusBadge.astro", {
    variant: "count",
    label: "12 orders",
    title: "Total",
  });
  assert.match(count, /data-tone="neutral"/);
  assert.match(count, /data-variant="count"/);
  assert.match(count, /data-compact/);
  assert.doesNotMatch(count, /<svg/);
  const passthrough = await render("src/components/admin/StatusBadge.astro", {
    tone: "ok",
    label: "Paid",
    "data-order-state": "paid",
  });
  assert.match(passthrough, /data-order-state="paid"/);
});

test("Notice picks role from tone, keeps an icon and passes attributes through", async () => {
  const roles: Record<string, string> = {
    info: "status",
    ok: "status",
    warn: "status",
    bad: "alert",
  };
  for (const [tone, role] of Object.entries(roles)) {
    const html = await render("src/components/admin/Notice.astro", {
      tone,
      title: "Heads up",
      id: "n1",
    });
    assert.match(html, new RegExp(`role="${role}"`), tone);
    assert.match(html, new RegExp(`data-tone="${tone}"`));
    assert.match(html, /<svg[^>]*aria-hidden="true"/);
    assert.match(html, /<strong class="inventory-notice-title">Heads up</);
    assert.match(html, /id="n1"/);
  }
  const quiet = await render("src/components/admin/Notice.astro", {
    tone: "bad",
    role: "none",
    plain: true,
    as: "p",
  });
  assert.doesNotMatch(quiet, /role=|<svg/);
  assert.match(quiet, /^<p /);
});

test("Button renders one primitive for buttons and links with variants and states", async () => {
  const button = await render("src/components/admin/Button.astro", {
    variant: "primary",
    type: "submit",
  });
  assert.match(
    button,
    /^<button[^>]*class="inventory-btn"[^>]*data-size="default"[^>]*type="submit"/,
  );
  assert.match(button, /data-variant="primary"/);
  const link = await render("src/components/admin/Button.astro", {
    href: "/inventory/orders",
    variant: "secondary",
    size: "compact",
    block: true,
  });
  assert.match(link, /^<a[^>]*href="\/inventory\/orders"/);
  assert.match(link, /data-size="compact"/);
  assert.match(link, /data-block/);
  const busy = await render("src/components/admin/Button.astro", {
    busy: true,
    variant: "danger",
  });
  assert.match(busy, /aria-busy="true"/);
  assert.match(busy, /disabled/);
  const disabledLink = await render("src/components/admin/Button.astro", {
    href: "/x",
    disabled: true,
  });
  assert.match(disabledLink, /aria-disabled="true"/);
  assert.doesNotMatch(disabledLink, /href=/);
});

test("Field wires label, help and error to its control", async () => {
  const html = await render("src/components/admin/Field.astro", {
    id: "sku",
    label: "SKU",
    help: "Letters and digits.",
    error: "SKU is required.",
    required: true,
  });
  assert.match(html, /<label[^>]*for="sku"/);
  assert.match(html, /id="sku-help"/);
  assert.match(html, /id="sku-error"/);
  assert.match(html, /<input[^>]*id="sku"[^>]*/);
  assert.match(html, /aria-describedby="sku-help sku-error"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /required/);
  const plain = await render("src/components/admin/Field.astro", {
    id: "note",
    label: "Note",
    optional: true,
  });
  assert.match(plain, /\(optional\)/);
  assert.doesNotMatch(plain, /aria-describedby|aria-invalid|-error/);
});

test("Field wrap mode links by nesting (no ids) and textarea renders its value", async () => {
  const wrapped = await render("src/components/admin/Field.astro", {
    wrap: true,
    label: "Variant key",
    name: "variantKey",
    help: "Hint.",
  });
  assert.match(
    wrapped,
    /<label[^>]*>\s*<span[^>]*>Variant key<\/span>\s*<input/,
  );
  assert.doesNotMatch(wrapped, /\sid=|\sfor=|aria-describedby/);
  const area = await render("src/components/admin/Field.astro", {
    as: "textarea",
    id: "summary-x",
    name: "summary",
    label: "Summary",
    rows: 3,
    value: "Hello",
  });
  assert.match(
    area,
    /<textarea[^>]*id="summary-x"[^>]*rows="3"[^>]*>Hello<\/textarea>/,
  );
  assert.match(area, /<label[^>]*for="summary-x"/);
});

test("AdminPageHeader styles buttons and forms in the action slot and drops the serif title", async () => {
  const html = await render("src/components/admin/AdminPageHeader.astro", {
    title: "Products",
    description: "Everything in stock.",
    crumbs: [
      { label: "Inventory", href: "/inventory/" },
      { label: "Products" },
    ],
  });
  assert.match(html, /<h1[^>]*>Products<\/h1>/);
  assert.match(
    html,
    /class="admin-page-description[^"]*"[^>]*>Everything in stock\./,
  );
  assert.match(html, /class="admin-page-actions[ "]/);
  const source = await readFile(
    new URL(
      "../../src/components/admin/AdminPageHeader.astro",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(source, /Georgia|#[0-9a-f]{3,6}\b|!important/i);
  const css = await readFile(
    new URL("../../src/styles/inventory-primitives.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /\.admin-page-actions\s+:is\(a, button, input\[type="submit"\]\)/,
  );
});

function hexOf(value: string) {
  return value.length === 4
    ? `#${[...value.slice(1)].map((c) => c + c).join("")}`
    : value;
}

function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(hexOf(a)), luminance(hexOf(b))].sort(
    (x, y) => y - x,
  );
  return (hi! + 0.05) / (lo! + 0.05);
}

test("every tone and button pair in the primitives meets 4.5:1 using the shared tokens", async () => {
  const read = (file: string) =>
    readFile(new URL(`../../src/styles/${file}`, import.meta.url), "utf8");
  const tokens = await read("inventory-tokens.css");
  const css = await read("inventory-primitives.css");
  const token = (name: string) =>
    tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{3,6})`, "i"))![1]!;
  const mapping = [
    ...css.matchAll(
      /\[data-tone="(\w+)"\]\s*\{[^}]*--tone-bg: var\(--(inv-tone-\w+-bg)\);[^}]*--tone-ink: var\(--(inv-tone-\w+-ink)\);/g,
    ),
  ];
  assert.deepEqual(mapping.map((match) => match[1]).sort(), [
    "bad",
    "info",
    "ok",
    "warn",
  ]);
  for (const [, tone, bg, ink] of mapping)
    assert.ok(
      bg === `inv-tone-${tone}-bg` && ink === `inv-tone-${tone}-ink`,
      `${tone} maps to its own tokens`,
    );
  for (const tone of ["ok", "info", "warn", "bad", "neutral"])
    assert.ok(
      contrast(token(`inv-tone-${tone}-bg`), token(`inv-tone-${tone}-ink`)) >=
        4.5,
      `${tone} badge and notice text`,
    );
  const buttons: [string, string, string][] = [
    ["primary", "inv-text-on-accent", "inv-accent"],
    ["primary hover", "inv-text-on-accent", "inv-accent-hover"],
    ["danger", "inv-text-on-accent", "inv-danger"],
    ["danger hover", "inv-text-on-accent", "inv-danger-hover"],
    ["secondary", "inv-text", "inv-surface-soft"],
    ["secondary hover", "inv-text", "inv-tray"],
    ["ghost", "inv-text", "inv-surface"],
    ["error text", "inv-tone-bad-ink", "inv-surface"],
  ];
  for (const [name, ink, bg] of buttons)
    assert.ok(contrast(token(ink), token(bg)) >= 4.5, `button ${name}`);
  assert.ok(contrast(token("inv-line-control"), token("inv-surface")) >= 3);
  assert.doesNotMatch(
    css,
    /#[0-9a-f]{3,6}\b/i,
    "primitives define no raw colours",
  );
  for (const variant of ["primary", "danger"])
    assert.match(css, new RegExp(`data-variant="${variant}"`));
});

test("button primitives never drop below the 44px target", async () => {
  const css = await readFile(
    new URL("../../src/styles/inventory-primitives.css", import.meta.url),
    "utf8",
  );
  const tokens = await readFile(
    new URL("../../src/styles/inventory-tokens.css", import.meta.url),
    "utf8",
  );
  const controls = await readFile(
    new URL("../../src/styles/inventory-controls.css", import.meta.url),
    "utf8",
  );
  assert.match(tokens, /--inv-control-min:\s*2\.75rem/);
  assert.match(controls, /@import "\.\/inventory-primitives\.css"/);
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/inventory-btn|admin-page-actions/.test(block[1]!)) continue;
    for (const height of block[2]!.matchAll(
      /min-(?:height|width):\s*([^;]+);/g,
    ))
      assert.match(height[1]!, /--inv-control-min/);
  }
  assert.doesNotMatch(css, /!important/);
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
  "rendered primitives meet target size, contrast, focus ring and 320px width",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const tones = ["ok", "info", "warn", "bad", "neutral"];
    const parts = [
      ...tones.map((tone) =>
        render("src/components/admin/StatusBadge.astro", {
          tone,
          label: "A rather long status label that must wrap between words",
        }),
      ),
      ...["ok", "info", "warn", "bad"].map((tone) =>
        render("src/components/admin/Notice.astro", { tone, title: "Notice" }),
      ),
      ...["primary", "secondary", "danger", "ghost"].flatMap((variant) => [
        render("src/components/admin/Button.astro", { variant }),
        render("src/components/admin/Button.astro", {
          variant,
          size: "compact",
          href: "/inventory/",
        }),
      ]),
      render("src/components/admin/Field.astro", {
        id: "f1",
        label: "Field",
        help: "Help",
        error: "Broken",
      }),
      render("src/components/admin/ReadState.astro", { unavailable: true }),
      render("src/components/admin/ReadState.astro", { missing: true }),
      render("src/components/admin/ReadState.astro", {
        empty: "Nothing here.",
      }),
    ];
    const html = (await Promise.all(parts)).join("\n");
    const page = await browser.newPage({
      viewport: { width: 320, height: 800 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap">${html.replaceAll("<slot />", "")}</main></body></html>`,
      );
      const result = await page.evaluate(() => {
        const luminance = (color: string) => {
          const [r, g, b] = color
            .match(/[\d.]+/g)!
            .slice(0, 3)
            .map((n) => {
              const v = Number(n) / 255;
              return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
            });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const ratio = (a: string, b: string) => {
          const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };
        const small = [
          ...document.querySelectorAll<HTMLElement>(".inventory-btn"),
        ]
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.height < 43.9 || box.width < 43.9).length;
        const buttons = document.querySelectorAll(".inventory-btn").length;
        const contrasts = [
          ...document.querySelectorAll<HTMLElement>(
            ".inventory-badge, .inventory-notice, .inventory-btn:not([data-variant=ghost])",
          ),
        ].map((el) => {
          const style = getComputedStyle(el);
          return ratio(style.color, style.backgroundColor);
        });
        const focus = (selector: string) => {
          const el = document.querySelector<HTMLElement>(selector)!;
          el.focus();
          const style = getComputedStyle(el);
          return [style.outlineStyle, style.outlineWidth, style.outlineOffset];
        };
        return {
          small,
          buttons,
          minContrast: Math.min(...contrasts),
          contrastCount: contrasts.length,
          buttonFocus: focus("button.inventory-btn"),
          linkFocus: focus("a.inventory-btn"),
          inputFocus: focus("#f1"),
          overflow: document.documentElement.scrollWidth - innerWidth,
          badgeWords: [
            ...document.querySelectorAll<HTMLElement>(".inventory-badge"),
          ].map((el) => getComputedStyle(el).overflowWrap),
        };
      });
      assert.equal(result.small, 0, "every button is at least 44x44");
      assert.equal(result.buttons, 10);
      assert.ok(result.minContrast >= 4.5, `contrast ${result.minContrast}`);
      assert.ok(result.contrastCount >= 17);
      for (const ring of [
        result.buttonFocus,
        result.linkFocus,
        result.inputFocus,
      ])
        assert.deepEqual(ring, ["solid", "2px", "2px"]);
      assert.ok(result.overflow <= 0, `overflow ${result.overflow}`);
      assert.ok(result.badgeWords.every((value) => value === "break-word"));
      const alerts = await page.getByRole("alert").count();
      assert.equal(alerts, 2, "bad notice and unavailable read state");
    } finally {
      await page.close();
    }
  },
);

domTest(
  "the remaining legacy chip and notice classes are skinned by the primitives until their consumers migrate",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "feedback.css",
          "growth-analytics.css",
          "maker.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main>
<span id="pill" class="pill">Rev 3</span><span id="warn" class="pill pill-warn">2 curing</span>
<ul id="errors" class="admin-errors"><li>Broken</li></ul><p id="feedback" class="admin-feedback">Saved</p>
<p id="f-ok" class="admin-feedback" data-state="ok">Saved</p><p id="f-err" class="admin-feedback" data-state="error">Failed</p>
</main></body></html>`,
      );
      const colours = await page.evaluate(() =>
        Object.fromEntries(
          [...document.querySelectorAll("main > *")].map((el) => {
            const style = getComputedStyle(el);
            return [el.id, [style.backgroundColor, style.color]];
          }),
        ),
      );
      const token = async (name: string) =>
        page.evaluate((property) => {
          const probe = document.createElement("i");
          probe.style.color = `var(--${property})`;
          document.body.append(probe);
          const value = getComputedStyle(probe).color;
          probe.remove();
          return value;
        }, name);
      const expectTone = async (id: string, tone: string) =>
        assert.deepEqual(
          colours[id],
          [
            await token(`inv-tone-${tone}-bg`),
            await token(`inv-tone-${tone}-ink`),
          ],
          `${id} uses the ${tone} tone`,
        );
      await expectTone("pill", "neutral");
      await expectTone("warn", "warn");
      await expectTone("errors", "bad");
      await expectTone("f-ok", "ok");
      await expectTone("f-err", "bad");
      await expectTone("feedback", "info");
    } finally {
      await page.close();
    }
  },
);

const filterProps = {
  action: "/inventory/history",
  idPrefix: "history",
  fields: [
    {
      name: "locationKey",
      label: "Location",
      kind: "select",
      value: "studio",
      allLabel: "All locations",
      options: [
        { value: "studio", label: "Studio" },
        { value: "stand", label: "Stand" },
      ],
    },
    { name: "from", label: "From", kind: "date", value: "2026-12-01" },
    { name: "q", label: "Reason contains", kind: "search", maxlength: 100 },
  ],
  hidden: { movementType: "order_pickup", from: "ignored", empty: "" },
  chips: [
    { label: "All types", href: "/inventory/history" },
    { label: "Pickups", href: "/x", current: true, count: 4 },
  ],
  chipsLabel: "Filter by movement type",
  active: [{ label: "Studio", removeHref: "/inventory/history?x=1" }],
  clearHref: "/inventory/history",
  resultText: "Showing 1–20 of 87",
};

test("FilterBar renders labelled controls, chips, removable filters and a live count", async () => {
  const html = await render(
    "src/components/admin/FilterBar.astro",
    filterProps,
  );
  assert.match(html, /<section[^>]*aria-label="Filters"[^>]*data-filter-bar/);
  assert.match(html, /data-filter-active="true"/);
  assert.match(html, /<details[^>]*inventory-filterbar-panel[^>]*open/);
  assert.match(html, /<summary[^>]*>\s*<span>\s*Filters\s*\(1\)/);
  assert.match(html, /<form method="get" action="\/inventory\/history"/);
  for (const name of ["locationKey", "from", "q"]) {
    const id = `history-${name}`;
    assert.match(
      html,
      new RegExp(`<label[^>]*for="${id}"`),
      `label for ${name}`,
    );
    assert.match(
      html,
      new RegExp(`id="${id}"[^>]*name="${name}"|name="${name}"[^>]*id="${id}"`),
    );
  }
  assert.match(html, /<option value="studio" selected>/);
  assert.match(html, /<option value(?:="")?>\s*All locations/);
  assert.match(
    html,
    /type="date"[^>]*value="2026-12-01"|value="2026-12-01"[^>]*type="date"/,
  );
  assert.match(html, /name="movementType" value="order_pickup"/);
  assert.doesNotMatch(html, /type="hidden"[^>]*name="from"|name="empty"/);
  assert.match(
    html,
    /<nav[^>]*inventory-chips is-scrollable[^>]*aria-label="Filter by movement type"/,
  );
  assert.match(
    html,
    /<a href="\/x" aria-current="page">\s*Pickups\s*<span class="inventory-chip-count">4</,
  );
  assert.equal((html.match(/aria-current/g) ?? []).length, 1);
  assert.match(html, /aria-label="Active filters"/);
  assert.match(html, /aria-label="Remove filter Studio"/);
  assert.match(html, /class="inventory-filterbar-clear"[^>]*>\s*Clear filters/);
  assert.match(
    html,
    /<p[^>]*role="status"[^>]*aria-live="polite"[^>]*data-filter-count[^>]*>\s*Showing 1–20 of 87/,
  );
  assert.match(html, /<button[^>]*type="submit"[^>]*>\s*Apply filters/);
});

test("FilterBar without filters shows no active list, clear link or empty containers", async () => {
  const html = await render("src/components/admin/FilterBar.astro", {
    action: "/inventory/orders",
    chips: [{ label: "All", href: "/inventory/orders", current: true }],
    chipsLabel: "Order state",
  });
  assert.doesNotMatch(
    html,
    /<details|<form|Active filters|data-filter-count|data-filter-active/,
  );
  assert.match(html, /aria-label="Order state"/);
});

test("DataTable renders a native table without redundant roles and a scroller hook", async () => {
  const html = await render(
    "src/components/admin/DataTable.astro",
    { caption: "Online orders" },
    {
      slots: {
        default:
          '<thead><tr><th scope="col">Order</th><th scope="col" class="is-numeric">Total</th></tr></thead><tbody><tr><td data-label="Order">#A1</td><td data-label="Total" class="is-numeric">$5.00</td></tr></tbody>',
      },
    },
  );
  assert.match(
    html,
    /<div[^>]*inventory-table-scroll[^>]*data-table-scroll[^>]*data-table-label="Online orders"/,
  );
  assert.match(html, /<table[^>]*class="inventory-table/);
  assert.doesNotMatch(html, /role="table"|tabindex/);
  assert.match(
    html,
    /<caption[^>]*inventory-visually-hidden[^>]*>\s*Online orders/,
  );
  assert.match(html, /<th scope="col"/);
  assert.match(html, /data-label="Total"/);
  const visible = await render("src/components/admin/DataTable.astro", {
    caption: "Stock",
    captionVisible: true,
  });
  assert.match(visible, /inventory-table-caption/);
});

test("DataTable passes id, hidden and scroller data hooks through", async () => {
  const html = await render("src/components/admin/DataTable.astro", {
    caption: "Stock",
    id: "stock-table",
    hidden: true,
    class: "stock-data",
    scrollAttrs: { "data-stock-wrap": true },
  });
  assert.match(html, /<div[^>]*class="inventory-table-scroll"[^>]*>/);
  assert.match(html, /<div[^>]*\shidden[\s>]/);
  assert.match(html, /<div[^>]*\sdata-stock-wrap/);
  assert.match(
    html,
    /<table id="stock-table" class="inventory-table stock-data"/,
  );
  const plain = await render("src/components/admin/DataTable.astro", {
    caption: "Stock",
  });
  assert.doesNotMatch(plain, /\shidden[\s>=]|\sid=/);
});

domTest(
  "FilterBar collapses on phones, DataTable becomes labelled cards and the scroller is focusable only when it overflows",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const { stripTypeScriptTypes } = await import("node:module");
    const scripts = await Promise.all(
      ["filter-bar.ts", "table-scroll.ts"].map(async (file) =>
        stripTypeScriptTypes(
          await readFile(new URL(`src/client/${file}`, root), "utf8"),
          { mode: "transform" },
        ),
      ),
    );
    const idle = await render("src/components/admin/FilterBar.astro", {
      ...filterProps,
      active: [],
      resultText: "87 movements",
    });
    const table = await render(
      "src/components/admin/DataTable.astro",
      { caption: "Orders" },
      {
        slots: {
          default: `<thead><tr><th scope="col">Order</th><th scope="col">Items</th><th scope="col" class="is-numeric">Total</th></tr></thead><tbody><tr><td data-label="Order">#A1B2C3D4</td><td data-label="Items">${"Synthetic soap, ".repeat(12)}</td><td data-label="Total" class="is-numeric">$5.00</td></tr></tbody>`,
        },
      },
    );
    const document_ = (width: number) =>
      `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap" style="width:${width}px">${idle}${table}</main></body></html>`;
    const run = async (width: number) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.setContent(document_(width));
      for (const content of scripts) await page.addScriptTag({ content });
      return page;
    };

    const phone = await run(390);
    try {
      assert.equal(
        await phone
          .locator("details.inventory-filterbar-panel")
          .evaluate((el: HTMLDetailsElement) => el.open),
        false,
      );
      const summary = phone.locator(".inventory-filterbar-summary");
      assert.ok((await summary.boundingBox())!.height >= 43.9);
      await summary.click();
      assert.equal(
        await phone
          .locator("details.inventory-filterbar-panel")
          .evaluate((el: HTMLDetailsElement) => el.open),
        true,
      );
      assert.equal(await phone.locator("#history-q").isVisible(), true);
      const label = await phone
        .locator(".inventory-table td[data-label=Total]")
        .evaluate((el) => getComputedStyle(el, "::before").content);
      assert.equal(label, '"Total"');
      assert.equal(
        await phone
          .locator(".inventory-table tbody tr")
          .evaluate((el) => getComputedStyle(el).display),
        "block",
      );
      assert.equal(
        await phone.locator("[data-table-scroll]").getAttribute("tabindex"),
        null,
      );
      assert.ok(
        await phone.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    } finally {
      await phone.close();
    }

    const desktop = await run(1280);
    try {
      assert.equal(
        await desktop
          .locator("details.inventory-filterbar-panel")
          .evaluate((el: HTMLDetailsElement) => el.open),
        true,
      );
      assert.equal(
        await desktop.locator(".inventory-filterbar-summary").isVisible(),
        false,
      );
      assert.equal(
        await desktop
          .locator("table.inventory-table")
          .evaluate((el) => getComputedStyle(el).display),
        "table",
      );
      assert.equal(
        await desktop.locator("[data-table-scroll]").getAttribute("tabindex"),
        null,
      );
    } finally {
      await desktop.close();
    }

    const narrow = await run(720);
    try {
      await narrow.locator("[data-table-scroll]").evaluate((el) => {
        (el as HTMLElement).style.maxWidth = "240px";
        el.querySelector("table")!.style.minWidth = "600px";
      });
      await narrow.waitForFunction(
        () =>
          document
            .querySelector("[data-table-scroll]")!
            .getAttribute("tabindex") === "0",
      );
      assert.equal(
        await narrow.locator("[data-table-scroll]").getAttribute("role"),
        "region",
      );
      assert.equal(
        await narrow.locator("[data-table-scroll]").getAttribute("aria-label"),
        "Orders",
      );
    } finally {
      await narrow.close();
    }
  },
);

test("FilterBar selects support a custom all value and required selects without an all option", async () => {
  const html = await render("src/components/admin/FilterBar.astro", {
    action: "/inventory/products",
    collapseOnPhone: false,
    fields: [
      {
        name: "category",
        label: "Category",
        kind: "select",
        value: "all",
        allValue: "all",
        allLabel: "All categories",
        options: [{ value: "soap", label: "Soap" }],
      },
      {
        name: "locationKey",
        label: "Location",
        kind: "select",
        required: true,
        value: "studio",
        options: [
          { value: "stand", label: "Stand" },
          { value: "studio", label: "Studio" },
        ],
      },
    ],
  });
  assert.match(html, /<option value="all" selected>\s*All categories/);
  const location = html.slice(html.indexOf('id="filter-locationKey"'));
  assert.match(location.slice(0, 200), /required/);
  assert.doesNotMatch(location.split("</select>")[0]!, /All\b/);
  assert.match(location, /<option value="studio" selected>/);
  assert.doesNotMatch(html, /data-collapse-phone/);
  const collapsing = await render("src/components/admin/FilterBar.astro", {
    action: "/x",
    fields: [{ name: "q", label: "Search" }],
  });
  assert.match(collapsing, /data-collapse-phone="true"/);
});

domTest(
  "a Field with a help popover keeps its control full width and on one grid column at 320px",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
          "inventory-field.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const field = await render(
      "src/components/admin/Field.astro",
      { id: "key", name: "key", label: "Product key", help: "Read-only." },
      {
        slots: {
          help: '<details class="admin-field-help"><summary aria-label="Help: Product key"><span aria-hidden="true">i</span></summary></details>',
        },
      },
    );
    const page = await browser.newPage({
      viewport: { width: 320, height: 700 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap">${field}</main></body></html>`,
      );
      const measured = await page.evaluate(() => {
        const host = document.querySelector<HTMLElement>(".inventory-field")!;
        const input = host.querySelector<HTMLElement>("input")!;
        return {
          columns: getComputedStyle(host).gridTemplateColumns.split(" ").length,
          input: input.getBoundingClientRect().width,
          host: host.getBoundingClientRect().width,
        };
      });
      assert.equal(measured.columns, 1);
      assert.ok(
        measured.input >= measured.host - 1,
        `input ${measured.input}px in a ${measured.host}px field`,
      );
    } finally {
      await page.close();
    }
  },
);

domTest("a hidden Button primitive stays hidden", async () => {
  const root = new URL("../../", import.meta.url);
  const css = (
    await Promise.all(
      ["inventory-tokens.css", "inventory-primitives.css"].map((file) =>
        readFile(new URL(`src/styles/${file}`, root), "utf8"),
      ),
    )
  ).join("\n");
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><style>${css}</style></head><body><button id="shown" class="inventory-btn">Shown</button><button id="gone" class="inventory-btn" hidden>Gone</button><a id="gone-link" class="inventory-btn" hidden href="/x">Gone</a></body></html>`,
    );
    assert.equal(await page.locator("#shown").isVisible(), true);
    assert.equal(await page.locator("#gone").isVisible(), false);
    assert.equal(await page.locator("#gone-link").isVisible(), false);
  } finally {
    await page.close();
  }
});

domTest(
  "FilterBar and DataTable never overflow the page at 320px with 200% text",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const bar = await render("src/components/admin/FilterBar.astro", {
      action: "/inventory/orders",
      label: "Filter orders",
      idPrefix: "order-filter",
      fields: [
        {
          name: "q",
          label: "Order ID",
          kind: "search",
          placeholder: "#A1B2C3D4 or full ID",
        },
        { name: "from", label: "From", kind: "date" },
        { name: "to", label: "To", kind: "date" },
        {
          name: "loc",
          label: "Location",
          kind: "select",
          options: [
            { value: "a", label: "A long location name that has to wrap" },
          ],
        },
      ],
      chips: [
        "All",
        "Needs attention",
        "Ready for pickup",
        "Awaiting payment",
        "Partly refunded",
      ].map((label, index) => ({
        label,
        href: "#",
        count: 12 + index,
        current: index === 0,
      })),
      active: [
        {
          label: "From 2026-12-01 to 2026-12-31 at a long place",
          removeHref: "#",
        },
      ],
      clearHref: "#",
      resultText: "123 orders match these filters.",
    });
    const page = await browser.newPage({
      viewport: { width: 320, height: 900 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap inventory-pages">${bar}</main></body></html>`,
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const offenders = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("main *")]
          .filter(
            (el) =>
              !el.closest(".inventory-chips") &&
              el.getBoundingClientRect().right > innerWidth + 1,
          )
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
      );
      assert.deepEqual(offenders, []);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "page does not scroll sideways",
      );
    } finally {
      await page.close();
    }
  },
);

test("AdminPageHeader builds one trail: ancestors, then the page title as the leaf", async () => {
  const trail = async (title: string, crumbs?: unknown) => {
    const html = await render("src/components/admin/AdminPageHeader.astro", {
      title,
      ...(crumbs ? { crumbs } : {}),
    });
    const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) =>
      m[1]!.replace(/<[^>]+>/g, "").trim(),
    );
    const leaf = html.match(
      /<span[^>]*aria-current="page"[^>]*>\s*([^<]+?)\s*</,
    )?.[1];
    return { items, leaf, links: (html.match(/<a /g) ?? []).length };
  };
  // section link + page: Section / Page
  assert.deepEqual(
    await trail("Online orders", [
      { label: "Orders", href: "/inventory/orders" },
    ]),
    {
      items: ["Orders", "Online orders"],
      leaf: "Online orders",
      links: 1,
    },
  );
  // a stale trailing leaf is replaced by the h1
  assert.deepEqual(
    (
      await trail("Stock history", [
        { label: "History", href: "/inventory/history" },
        { label: "Products" },
      ])
    ).items,
    ["History", "Stock history"],
  );
  // single non-link crumb equal to the title gets the Inventory root
  assert.deepEqual((await trail("Products", [{ label: "Products" }])).items, [
    "Inventory",
    "Products",
  ]);
  // a section link that repeats the title is not shown twice
  assert.deepEqual(
    (
      await trail("Products", [
        { label: "Products", href: "/inventory/products" },
      ])
    ).items,
    ["Inventory", "Products"],
  );
  assert.deepEqual(
    (
      await trail("Store settings", [
        { label: "Store settings", href: "/inventory/store" },
        { label: "Checkout" },
      ])
    ).items,
    ["Inventory", "Store settings"],
  );
  // depth three stays depth three
  assert.deepEqual(
    (
      await trail("Order #A1", [
        { label: "Orders", href: "/inventory/orders" },
        { label: "Online orders", href: "/inventory/orders" },
      ])
    ).items,
    ["Orders", "Online orders", "Order #A1"],
  );
  // lone non-link section that differs from the title is a section: Section / Page
  assert.deepEqual((await trail("Batches", [{ label: "Supplies" }])).items, [
    "Supplies",
    "Batches",
  ]);
  // no crumbs (public shell): no trail
  assert.deepEqual((await trail("Sign in")).items, []);
});

test("status badges have one size, count chips the other, and Field help sits below the control", async () => {
  const status = await render("src/components/admin/StatusBadge.astro", {
    tone: "ok",
    label: "Paid",
    compact: true,
  });
  assert.doesNotMatch(
    status,
    /data-compact/,
    "compact does not shrink a status badge",
  );
  const count = await render("src/components/admin/StatusBadge.astro", {
    variant: "count",
    label: "12",
  });
  assert.match(count, /data-compact/);
  const field = await render("src/components/admin/Field.astro", {
    id: "sku",
    label: "SKU",
    help: "Letters and digits.",
    error: "Required.",
  });
  assert.ok(
    field.indexOf("<input") < field.indexOf('id="sku-help"'),
    "help follows the control",
  );
  assert.ok(
    field.indexOf('id="sku-help"') < field.indexOf('id="sku-error"'),
    "error follows the help",
  );
});

domTest(
  "crumb links are 44px, badges and notices share shape, headings follow the scale, Field rows align",
  async () => {
    const root = new URL("../../", import.meta.url);
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
          "inventory-shell.css",
        ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const header = await render("src/components/admin/AdminPageHeader.astro", {
      title: "Online orders",
      description: "Online checkouts and their pickup status.",
      crumbs: [{ label: "Orders", href: "/inventory/orders" }],
    });
    const scoped = (
      styles.get(
        new URL("src/components/admin/AdminPageHeader.astro", root).href,
      ) ?? []
    ).join("\n");
    const parts = (
      await Promise.all([
        render("src/components/admin/StatusBadge.astro", {
          tone: "ok",
          label: "Paid",
        }),
        render("src/components/admin/StatusBadge.astro", {
          variant: "count",
          label: "12 orders",
        }),
        render("src/components/admin/Notice.astro", {
          tone: "info",
          title: "Note",
        }),
        render("src/components/admin/ReadState.astro", {
          empty: "Nothing here.",
        }),
        render("src/components/admin/Field.astro", {
          id: "a",
          label: "Short",
          help: "Help text below the control",
        }),
        render("src/components/admin/Field.astro", { id: "b", label: "Other" }),
      ])
    ).join("\n");
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}\n${scoped}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap inventory-root">${header}<h2 id="h2">Section</h2><h3 id="h3">Row</h3><h2 id="day" class="history-day-heading">Fri, Dec 18</h2><div style="display:flex;gap:16px;align-items:flex-start" id="row">${parts.split("\n").slice(-0).join("\n")}</div></main></body></html>`,
      );
      const result = await page.evaluate(() => {
        const box = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        const style = (selector: string) =>
          getComputedStyle(document.querySelector(selector)!);
        return {
          crumb: [box(".admin-crumbs a").height, box(".admin-crumbs a").width],
          crumbBar: box(".admin-crumbs").height,
          statusSize: style(".inventory-badge:not([data-variant])").fontSize,
          countSize: style(".inventory-badge[data-variant=count]").fontSize,
          badgeRadius: style(".inventory-badge").borderTopLeftRadius,
          notice: [
            style(".inventory-notice:not(.inventory-empty-state)")
              .borderTopLeftRadius,
            style(".inventory-notice:not(.inventory-empty-state)").paddingTop,
            style(".inventory-notice:not(.inventory-empty-state)").paddingLeft,
          ],
          empty: [
            style(".inventory-empty-state").borderTopLeftRadius,
            style(".inventory-empty-state").paddingTop,
            style(".inventory-empty-state").paddingLeft,
          ],
          h2: style("#h2").fontSize,
          h3: style("#h3").fontSize,
          day: [style("#day").fontSize, style("#day").fontWeight],
          emptyTitle: style(".inventory-empty-state h2").fontSize,
          description: style(".admin-page-description").fontSize,
          labelTops: [
            ...document.querySelectorAll(".inventory-field-label"),
          ].map((el) => Math.round(el.getBoundingClientRect().top)),
          inputTops: [
            ...document.querySelectorAll(".inventory-field input"),
          ].map((el) => Math.round(el.getBoundingClientRect().top)),
          helpBelow: box(".inventory-field-help").top >= box("#a").bottom,
        };
      });
      assert.ok(
        result.crumb[0]! >= 43.9 && result.crumb[1]! >= 43.9,
        `crumb ${result.crumb}`,
      );
      assert.ok(
        result.crumbBar < 30,
        `crumb bar stays slim (${result.crumbBar}px)`,
      );
      assert.equal(result.statusSize, "13px");
      assert.equal(result.countSize, "12px");
      assert.equal(result.badgeRadius, "999px");
      assert.deepEqual(
        result.notice,
        result.empty,
        "notice and empty state share radius and padding",
      );
      assert.equal(result.h2, "20px");
      assert.equal(result.h3, "16px");
      assert.deepEqual(result.day, ["14px", "600"]);
      assert.equal(result.emptyTitle, "16px");
      assert.equal(result.description, "16px");
      assert.equal(
        result.labelTops[0],
        result.labelTops[1],
        "labels share a top edge",
      );
      assert.ok(result.helpBelow, "help is below the control");
    } finally {
      await page.close();
    }
  },
);

domTest(
  "kit inputs, selects and textareas follow the control spec: 16px text and at least 44px at 390 and 1280",
  async () => {
    const root = new URL("../../", import.meta.url);
    const read = (file: string) =>
      readFile(new URL(`src/styles/${file}`, root), "utf8");
    const css = (
      await Promise.all(
        [
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
        ].map(read),
      )
    )
      .join("\n")
      .replace(/@import[^;]+;/g, "");
    const bar = await render("src/components/admin/FilterBar.astro", {
      action: "/x",
      fields: [
        { name: "q", label: "Search", kind: "search" },
        { name: "from", label: "From", kind: "date" },
        {
          name: "loc",
          label: "Location",
          kind: "select",
          options: [{ value: "a", label: "A" }],
        },
      ],
    });
    const field = await render("src/components/admin/Field.astro", {
      id: "f",
      label: "Field",
      help: "Help",
    });
    const scoped = (
      styles.get(
        new URL("src/components/admin/AdminSelect.astro", root).href,
      ) ?? []
    ).join("\n");
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(
          `<!doctype html><html lang="en"><head><style>${css}\n${scoped}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap inventory-root">${bar}${field}</main></body></html>`,
        );
        await page
          .locator("details.inventory-filterbar-panel")
          .evaluate((el) => {
            (el as HTMLDetailsElement).open = true;
          });
        const controls = await page.evaluate(() =>
          [...document.querySelectorAll("input, select, textarea")]
            .filter((el) => (el as HTMLInputElement).type !== "hidden")
            .map((el) => {
              const box = el.getBoundingClientRect();
              return [
                el.tagName.toLowerCase(),
                getComputedStyle(el).fontSize,
                box.height,
              ] as const;
            }),
        );
        assert.equal(controls.length, 4);
        for (const [tag, size, height] of controls) {
          assert.equal(size, "16px", `${tag} font at ${width}`);
          assert.ok(height >= 43.9, `${tag} is ${height}px at ${width}`);
        }
      } finally {
        await page.close();
      }
    }
  },
);
