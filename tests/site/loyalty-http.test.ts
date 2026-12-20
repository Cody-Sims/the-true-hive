import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { parse } from "es-module-lexer";
import type { Pool, PoolClient, QueryResult } from "pg";
import type { MemberSession } from "../../src/server/auth/member.ts";
import {
  DEFAULT_LOYALTY_POLICY,
  computeHoneycombProgress,
} from "../../src/domain/loyalty.ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import {
  LoyaltyBoundaryError,
  adjustCustomerLoyaltyPoints,
  awardOrderLoyaltyPoints,
  awardStandSaleLoyaltyPoints,
  claimFreeBarVoucher,
  clawbackOrderLoyaltyPoints,
  getBuyerRewardsSummary,
  type BuyerRewardsSummary,
  type ClaimFreeBarVoucherResult,
} from "../../src/server/growth/loyalty.ts";
import { makerWrite } from "../../src/server/inventory/maker.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import {
  createRewardsSummaryHandler,
  type RewardsSummaryDependencies,
} from "../../src/pages/api/rewards/summary.ts";
import {
  createRewardsClaimHandler,
  type RewardsClaimDependencies,
} from "../../src/pages/api/rewards/claim.ts";
import {
  PENDING_PROMO_STORAGE_KEY,
  buildHoneycombSvgMarkup,
  storePendingPromoCode,
} from "../../src/client/rewards.ts";
import { buyerHeaders } from "../fixtures/buyer.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://thetruehive.com";

function inlineModule(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

interface RenderOverrides {
  modules?: Record<string, string>;
}

async function compileAstroModule(
  file: URL,
  overrides: RenderOverrides = {},
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    for (const [suffix, code] of Object.entries(overrides.modules ?? {})) {
      if (file.pathname.endsWith(suffix)) return inlineModule(code);
    }
    const source = await readFile(file, "utf8");
    let code = file.pathname.endsWith(".astro")
      ? transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        }).code
      : file.pathname.endsWith(".ts")
        ? stripTypeScriptTypes(source, { mode: "transform" })
        : source;
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.endsWith("?url") || item.specifier.endsWith(".webp")
          ? inlineModule(`export default ${JSON.stringify(item.specifier)}`)
          : item.specifier === "astro:assets"
            ? inlineModule(`
                import { createComponent, render, spreadAttributes } from ${JSON.stringify(import.meta.resolve("astro/compiler-runtime"))};
                export const Image = createComponent((_result, props) =>
                  render\`<img\${spreadAttributes(props)}>\`);
              `)
            : item.specifier.startsWith(".")
              ? await compileAstroModule(
                  new URL(item.specifier, file),
                  overrides,
                  cache,
                )
              : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inlineModule(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

async function renderAstro(
  relativePath: string,
  options: {
    props?: Record<string, unknown>;
    url?: string;
    headers?: Record<string, string>;
    authorized?: boolean;
    overrides?: RenderOverrides;
  } = {},
) {
  const component = await import(
    await compileAstroModule(
      new URL(relativePath, root),
      options.overrides ?? {},
    )
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props: options.props ?? {},
    request: new Request(
      new URL(options.url ?? "/", origin),
      options.headers ? { headers: options.headers } : undefined,
    ),
    locals: options.authorized
      ? {
          nonce: "test-nonce",
          admin: { uid: "admin-uid", actorId: "operator:test" },
          csrfToken: "test-csrf",
        }
      : { nonce: "test-nonce" },
  });
}

function makeSummary(
  pointsBalance: number,
  overrides: Partial<BuyerRewardsSummary> = {},
): BuyerRewardsSummary {
  const policy = overrides.policy ?? DEFAULT_LOYALTY_POLICY;
  return {
    enrolled: true,
    loyaltyEnabled: true,
    pointsBalance,
    policy,
    freeBarMaxValueMinor: 1200,
    progress: computeHoneycombProgress(pointsBalance, policy),
    referralCode: "HIVE-7K4M",
    referralUrl: "https://thetruehive.com/r/HIVE-7K4M",
    activeVouchers: [],
    recentLedger: [],
    ...overrides,
  };
}

// Minimal in-memory PostgreSQL query router for deterministic transactional unit tests.
interface FakeCustomer {
  customer_id: string;
  email_normalized: string;
  email_hash: string;
  alias_guard_hash: string;
  referral_code: string;
  points_balance: number;
  revision: number;
}
interface FakeLedgerRow {
  entry_id: string;
  customer_id: string;
  points_delta: number;
  balance_after: number;
  entry_type: string;
  order_key: string | null;
  stand_sale_id: string | null;
  feedback_id: string | null;
  voucher_id: string | null;
  operation_id: string;
  reason: string;
  created_at: string;
}
interface FakeVoucherRow {
  voucher_id: string;
  code: string;
  customer_id: string;
  source: string;
  kind: "free_bar" | "percent_off";
  max_value_minor: number | null;
  percent_bps: number | null;
  state: string;
  expires_at: string | null;
  created_at: string;
}
interface FakeOrderRow {
  order_key: string;
  buyer_hash: string | null;
  buyer_access_expires_at: Date;
  customer_id: string | null;
  customer_email_hash: string | null;
  state: string;
  revoked?: boolean;
  created_at: string;
}

function createFakeLoyaltyDb(options?: {
  loyaltyEnabled?: boolean;
  forceOrderEarnRace?: boolean;
}) {
  const settings = {
    loyalty_enabled: options?.loyaltyEnabled ?? true,
    points_per_bar: 100,
    points_for_free_bar: 500,
    feedback_bonus_points: 50,
    free_bar_max_value_minor: 1200,
    referred_discount_bps: 2500,
  };
  const customers: FakeCustomer[] = [];
  const ledger: FakeLedgerRow[] = [];
  const vouchers: FakeVoucherRow[] = [];
  const orders: FakeOrderRow[] = [];
  const adminOps: {
    operation_id: string;
    action: string;
    resource_key: string;
    request_hash: string;
    result: Record<string, unknown>;
  }[] = [];
  const variants = new Map<string, number>([
    ["true-4oz-bar", 1],
    ["true-1oz-wolf", 0.5],
  ]);
  const levels = new Map<
    string,
    {
      variant_key: string;
      location_key: string;
      on_hand: number;
      held: number;
      committed: number;
      unavailable: number;
      revision: number;
      sku: string;
      label: string;
      title: string;
      active: boolean;
      archived: boolean;
      bar_equivalent: number;
    }
  >([
    [
      "studio:true-4oz-bar",
      {
        variant_key: "true-4oz-bar",
        location_key: "studio",
        on_hand: 20,
        held: 0,
        committed: 0,
        unavailable: 0,
        revision: 1,
        sku: "TH-TRUE-4OZ",
        label: "4 oz Bar",
        title: "The True Soap",
        active: true,
        archived: false,
        bar_equivalent: 1,
      },
    ],
    [
      "studio:true-1oz-wolf",
      {
        variant_key: "true-1oz-wolf",
        location_key: "studio",
        on_hand: 20,
        held: 0,
        committed: 0,
        unavailable: 0,
        revision: 1,
        sku: "TH-TRUE-1OZ",
        label: "1 oz Wolf",
        title: "The True Soap",
        active: true,
        archived: false,
        bar_equivalent: 0.5,
      },
    ],
  ]);
  const standSales: {
    sale_id: string;
    channel: string;
    sold_at: string;
    source: string;
  }[] = [];
  const standSaleLines: {
    sale_id: string;
    variant_key: string;
    title: string;
    label: string;
    quantity: number;
  }[] = [];

  let savepointSnapshot: {
    customers: FakeCustomer[];
    ledger: FakeLedgerRow[];
    vouchers: FakeVoucherRow[];
  } | null = null;
  let raceTriggered = false;

  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult> => {
    const text = sql.replace(/\s+/g, " ").trim();
    const ok = (rows: Record<string, unknown>[]): QueryResult =>
      ({
        rows,
        rowCount: rows.length,
        command: "",
        oid: 0,
        fields: [],
      }) as QueryResult;

    if (
      /^BEGIN/i.test(text) ||
      /^COMMIT$/i.test(text) ||
      /^ROLLBACK$/i.test(text) ||
      /^SELECT pg_advisory_xact_lock/i.test(text)
    ) {
      return ok([]);
    }
    if (/^SAVEPOINT /i.test(text)) {
      savepointSnapshot = {
        customers: customers.map((c) => ({ ...c })),
        ledger: ledger.map((l) => ({ ...l })),
        vouchers: vouchers.map((v) => ({ ...v })),
      };
      return ok([]);
    }
    if (/^RELEASE SAVEPOINT /i.test(text)) {
      savepointSnapshot = null;
      return ok([]);
    }
    if (/^ROLLBACK TO SAVEPOINT /i.test(text)) {
      if (savepointSnapshot) {
        customers.splice(0, customers.length, ...savepointSnapshot.customers);
        ledger.splice(0, ledger.length, ...savepointSnapshot.ledger);
        vouchers.splice(0, vouchers.length, ...savepointSnapshot.vouchers);
      }
      return ok([]);
    }

    if (/FROM growth_settings/i.test(text)) {
      return ok([{ ...settings }]);
    }

    if (
      /SELECT .* FROM loyalty_ledger WHERE order_key = \$1 AND entry_type = \$2/i.test(
        text,
      )
    ) {
      const found = ledger.filter(
        (row) => row.order_key === params[0] && row.entry_type === params[1],
      );
      return ok(found as unknown as Record<string, unknown>[]);
    }

    if (
      /SELECT .* FROM loyalty_ledger WHERE stand_sale_id = \$1 AND entry_type = 'stand_sale_earn'/i.test(
        text,
      )
    ) {
      const found = ledger.filter(
        (row) =>
          row.stand_sale_id === params[0] &&
          row.entry_type === "stand_sale_earn",
      );
      return ok(found as unknown as Record<string, unknown>[]);
    }

    if (
      /FROM loyalty_ledger l LEFT JOIN reward_vouchers v/i.test(text) &&
      /WHERE l\.operation_id = \$1/i.test(text)
    ) {
      const row = ledger.find((l) => l.operation_id === params[0]);
      if (!row) return ok([]);
      const v = vouchers.find((x) => x.voucher_id === row.voucher_id);
      return ok([
        {
          ...row,
          code: v?.code ?? null,
          source: v?.source ?? null,
          kind: v?.kind ?? null,
          max_value_minor: v?.max_value_minor ?? null,
          percent_bps: v?.percent_bps ?? null,
          state: v?.state ?? null,
          expires_at: v?.expires_at ?? null,
          voucher_created_at: v?.created_at ?? null,
        },
      ]);
    }

    if (/SELECT .* FROM loyalty_ledger WHERE operation_id = \$1/i.test(text)) {
      const found = ledger.filter((row) => row.operation_id === params[0]);
      return ok(found as unknown as Record<string, unknown>[]);
    }

    if (/FROM product_variants WHERE variant_key = ANY/i.test(text)) {
      const keys = params[0] as string[];
      return ok(
        keys
          .filter((k) => variants.has(k))
          .map((k) => ({ variant_key: k, bar_equivalent: variants.get(k)! })),
      );
    }

    if (
      /SELECT customer_id(?:, customer_email_hash)? FROM orders WHERE order_key = \$1/i.test(
        text,
      )
    ) {
      const o = orders.find((x) => x.order_key === params[0]);
      return ok(
        o
          ? [
              {
                customer_id: o.customer_id,
                customer_email_hash: o.customer_email_hash,
              },
            ]
          : [],
      );
    }

    if (
      /UPDATE orders SET customer_id = \$2 WHERE order_key = \$1/i.test(text)
    ) {
      const o = orders.find((x) => x.order_key === params[0]);
      if (o && !o.customer_id) o.customer_id = String(params[1]);
      return ok([]);
    }

    if (/COALESCE\(SUM\(l\.points_delta\)/i.test(text)) {
      const buyerHash = String(params[0]);
      const nowDate = params[1] as Date;
      const orderKeys = new Set(
        orders
          .filter(
            (o) =>
              o.buyer_hash === buyerHash &&
              o.buyer_access_expires_at.getTime() > nowDate.getTime() &&
              !o.revoked,
          )
          .map((o) => o.order_key),
      );
      const total = ledger
        .filter(
          (l) =>
            l.entry_type === "order_earn" &&
            l.order_key !== null &&
            orderKeys.has(l.order_key),
        )
        .reduce((sum, l) => sum + l.points_delta, 0);
      return ok([{ points_earned: String(total) }]);
    }

    if (/FROM customer_accounts WHERE email_hash = \$1/i.test(text)) {
      const c = customers.find((x) => x.email_hash === params[0]);
      return ok(c ? [{ ...c }] : []);
    }

    if (/FROM customer_accounts WHERE customer_id = \$1/i.test(text)) {
      const c = customers.find((x) => x.customer_id === params[0]);
      return ok(c ? [{ ...c }] : []);
    }

    if (/INSERT INTO customer_accounts/i.test(text)) {
      const [id, email, hash, alias, code] = params as [
        string,
        string,
        string,
        string,
        string,
      ];
      if (
        customers.some((c) => c.email_hash === hash || c.referral_code === code)
      ) {
        return ok([]);
      }
      const created: FakeCustomer = {
        customer_id: id,
        email_normalized: email,
        email_hash: hash,
        alias_guard_hash: alias,
        referral_code: code,
        points_balance: 0,
        revision: 1,
      };
      customers.push(created);
      return ok([{ ...created }]);
    }

    if (
      /UPDATE customer_accounts SET points_balance = points_balance \+ \$2/i.test(
        text,
      )
    ) {
      const c = customers.find((x) => x.customer_id === params[0]);
      if (!c) return ok([]);
      c.points_balance += Number(params[1]);
      c.revision += 1;
      return ok([{ points_balance: c.points_balance }]);
    }

    if (
      /UPDATE customer_accounts SET points_balance = points_balance - \$2/i.test(
        text,
      )
    ) {
      const c = customers.find((x) => x.customer_id === params[0]);
      const delta = Number(params[1]);
      if (!c || c.points_balance < delta) return ok([]);
      c.points_balance -= delta;
      c.revision += 1;
      return ok([{ points_balance: c.points_balance }]);
    }

    if (/UPDATE customer_accounts SET points_balance = \$2/i.test(text)) {
      const c = customers.find((x) => x.customer_id === params[0]);
      if (!c) return ok([]);
      c.points_balance = Number(params[1]);
      c.revision += 1;
      return ok([{ points_balance: c.points_balance }]);
    }

    if (/INSERT INTO reward_vouchers/i.test(text)) {
      const [voucherId, code, customerId, source, kind, maxValue] = params as [
        string,
        string,
        string,
        string,
        "free_bar" | "percent_off",
        number | null,
      ];
      if (vouchers.some((v) => v.code === code)) return ok([]);
      const row: FakeVoucherRow = {
        voucher_id: voucherId,
        code,
        customer_id: customerId,
        source,
        kind,
        max_value_minor: maxValue,
        percent_bps: null,
        state: "active",
        expires_at: null,
        created_at: new Date().toISOString(),
      };
      vouchers.push(row);
      return ok([
        {
          voucherId: row.voucher_id,
          code: row.code,
          source: row.source,
          kind: row.kind,
          maxValueMinor: row.max_value_minor,
          percentBps: row.percent_bps,
          state: row.state,
          expiresAt: row.expires_at,
          createdAt: row.created_at,
        },
      ]);
    }

    if (/INSERT INTO loyalty_ledger/i.test(text)) {
      const [
        entryId,
        customerId,
        pointsDelta,
        balanceAfter,
        entryType,
        orderKey,
        standSaleId,
        feedbackId,
        voucherId,
        operationId,
        reason,
      ] = params as [
        string,
        string,
        number,
        number,
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string,
      ];
      if (pointsDelta === 0) {
        throw Object.assign(new Error("check violation"), { code: "23514" });
      }
      if (
        options?.forceOrderEarnRace &&
        entryType === "order_earn" &&
        !raceTriggered
      ) {
        raceTriggered = true;
        // Simulate another concurrent worker committing the exact row first.
        const racedRow: FakeLedgerRow = {
          entry_id: randomUUID(),
          customer_id: customerId,
          points_delta: pointsDelta,
          balance_after: balanceAfter,
          entry_type: "order_earn",
          order_key: orderKey,
          stand_sale_id: null,
          feedback_id: null,
          voucher_id: null,
          operation_id: randomUUID(),
          reason: "Raced order earn",
          created_at: new Date().toISOString(),
        };
        if (savepointSnapshot) {
          savepointSnapshot.ledger.push(racedRow);
        }
        ledger.push(racedRow);
        throw Object.assign(new Error("duplicate key"), {
          code: "23505",
          constraint: "loyalty_ledger_order_entry_unique",
        });
      }
      if (ledger.some((l) => l.operation_id === operationId)) {
        throw Object.assign(new Error("duplicate op"), {
          code: "23505",
          constraint: "loyalty_ledger_operation_id_key",
        });
      }
      const created: FakeLedgerRow = {
        entry_id: entryId,
        customer_id: customerId,
        points_delta: pointsDelta,
        balance_after: balanceAfter,
        entry_type: entryType,
        order_key: orderKey,
        stand_sale_id: standSaleId,
        feedback_id: feedbackId,
        voucher_id: voucherId,
        operation_id: operationId,
        reason,
        created_at: new Date().toISOString(),
      };
      ledger.push(created);
      return ok([{ entry_id: entryId }]);
    }

    if (/FROM reward_vouchers WHERE customer_id = \$1/i.test(text)) {
      const nowDate = params[1] as Date;
      return ok(
        vouchers
          .filter(
            (v) =>
              v.customer_id === params[0] &&
              v.state === "active" &&
              (!v.expires_at ||
                new Date(v.expires_at).getTime() > nowDate.getTime()),
          )
          .slice(0, 20)
          .map((v) => ({
            voucherId: v.voucher_id,
            code: v.code,
            source: v.source,
            kind: v.kind,
            maxValueMinor: v.max_value_minor,
            percentBps: v.percent_bps,
            state: v.state,
            expiresAt: v.expires_at,
            createdAt: v.created_at,
          })),
      );
    }

    if (/FROM loyalty_ledger WHERE customer_id = \$1/i.test(text)) {
      return ok(
        ledger
          .filter((l) => l.customer_id === params[0])
          .reverse()
          .slice(0, 15)
          .map((l) => ({
            entryId: l.entry_id,
            pointsDelta: l.points_delta,
            balanceAfter: l.balance_after,
            entryType: l.entry_type,
            reason: l.reason,
            createdAt: l.created_at,
          })),
      );
    }

    if (/FROM admin_operations WHERE operation_id/i.test(text)) {
      const op = adminOps.find((x) => x.operation_id === params[0]);
      return ok(
        op ? [{ request_hash: op.request_hash, result: op.result }] : [],
      );
    }

    if (/INSERT INTO admin_operations/i.test(text)) {
      const hasLiteralAction = /'loyalty_adjust'/i.test(text);
      adminOps.push({
        operation_id: String(params[0]),
        action: hasLiteralAction ? "loyalty_adjust" : String(params[2]),
        resource_key: String(hasLiteralAction ? params[2] : params[3]),
        request_hash: String(hasLiteralAction ? params[3] : params[4]),
        result: JSON.parse(String(params[params.length - 1])),
      });
      return ok([]);
    }

    // Stand sales (maker.ts) queries
    if (
      /FROM inventory_locations WHERE location_key=\$1 AND active/i.test(text)
    ) {
      return ok(params[0] === "studio" ? [{ "?column?": 1 }] : []);
    }
    if (/FROM inventory_levels l JOIN product_variants v/i.test(text)) {
      const locationKey = String(params[0]);
      const keys = params[1] as string[];
      return ok(
        keys
          .map((k) => levels.get(`${locationKey}:${k}`))
          .filter((r): r is NonNullable<typeof r> => Boolean(r))
          .map((r) => ({ ...r })),
      );
    }
    if (/INSERT INTO stand_sales/i.test(text)) {
      standSales.push({
        sale_id: String(params[0]),
        channel: String(params[4]),
        sold_at: String(params[3]),
        source: String(params[5]),
      });
      return ok([]);
    }
    if (/INSERT INTO stand_sale_lines/i.test(text)) {
      standSaleLines.push({
        sale_id: String(params[0]),
        variant_key: String(params[1]),
        quantity: Number(params[2]),
        title: String(params[5]),
        label: String(params[6]),
      });
      return ok([]);
    }
    if (/UPDATE inventory_levels SET on_hand=\$3/i.test(text)) {
      const level = levels.get(`${params[1]}:${params[0]}`);
      if (level) {
        level.on_hand = Number(params[2]);
        level.revision += 1;
      }
      return ok([]);
    }
    if (/INSERT INTO inventory_movements/i.test(text)) {
      return ok([]);
    }
    if (/FROM stand_sales/i.test(text)) {
      const rows = params[0]
        ? standSales.filter((s) => s.sale_id === params[0])
        : standSales;
      return ok(
        rows.map((s) => ({
          id: s.sale_id,
          channel: s.channel,
          soldAt: s.sold_at,
          source: s.source,
        })),
      );
    }
    if (/FROM stand_sale_lines WHERE sale_id=\$1/i.test(text)) {
      return ok(
        standSaleLines
          .filter((l) => l.sale_id === params[0])
          .map((l) => ({
            variantKey: l.variant_key,
            title: l.title,
            label: l.label,
            quantity: l.quantity,
          })),
      );
    }

    throw new Error(`Unhandled fake SQL: ${text}`);
  };

  const client = {
    query,
    release: () => {},
  } as unknown as PoolClient;

  const pool = {
    query,
    connect: async () => client,
  } as unknown as Pool;

  return {
    pool,
    client,
    settings,
    customers,
    ledger,
    vouchers,
    orders,
    adminOps,
    levels,
  };
}

// =========================================================================
// 1. Transactional Loyalty Ledger Unit Tests
// =========================================================================

test("awardOrderLoyaltyPoints skips disabled loyalty and free reward_voucher orders, awards bar-equivalent points, and is idempotent", async () => {
  const disabledDb = createFakeLoyaltyDb({ loyaltyEnabled: false });
  const orderId = randomUUID();
  const skippedDisabled = await awardOrderLoyaltyPoints(disabledDb.client, {
    orderId,
    buyerEmail: "alice@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 2 }],
    paymentChannel: "stripe",
  });
  assert.equal(skippedDisabled.status, "skipped");
  assert.equal(disabledDb.customers.length, 0);

  const db = createFakeLoyaltyDb({ loyaltyEnabled: true });
  db.orders.push({
    order_key: orderId,
    buyer_hash: "a".repeat(64),
    buyer_access_expires_at: new Date(Date.now() + 86_400_000),
    customer_id: null,
    customer_email_hash: null,
    state: "paid",
    created_at: new Date().toISOString(),
  });

  // Free reward_voucher order earns 0 points
  const freeOrder = await awardOrderLoyaltyPoints(db.client, {
    orderId: randomUUID(),
    buyerEmail: "alice@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
    paymentChannel: "reward_voucher",
    totalMinor: 0,
  });
  assert.equal(freeOrder.status, "skipped");
  assert.equal(freeOrder.pointsAwarded, 0);

  // Paid order resolves recipe_bar_equivalent from product_variants: 2*1.0 + 1*0.5 = 250 pts
  const awarded = await awardOrderLoyaltyPoints(db.client, {
    orderId,
    buyerEmail: "  Alice@Example.com ",
    lines: [
      { variantKey: "true-4oz-bar", quantity: 2 },
      { variantKey: "true-1oz-wolf", quantity: 1 },
    ],
    paymentChannel: "stripe",
    totalMinor: 2900,
  });
  assert.equal(awarded.status, "awarded");
  assert.equal(awarded.pointsAwarded, 250);
  assert.equal(awarded.balanceAfter, 250);
  assert.equal(db.customers.length, 1);
  assert.equal(db.customers[0]!.email_normalized, "alice@example.com");
  assert.match(db.customers[0]!.referral_code, /^HIVE-[A-Z0-9]{4}$/);
  assert.equal(db.orders[0]!.customer_id, awarded.customerId);
  assert.equal(db.ledger.length, 1);
  assert.equal(db.ledger[0]!.entry_type, "order_earn");

  // Duplicate call is idempotent
  const replay = await awardOrderLoyaltyPoints(db.client, {
    orderId,
    buyerEmail: "alice@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 2 }],
    paymentChannel: "stripe",
  });
  assert.equal(replay.status, "already_processed");
  assert.equal(db.customers[0]!.points_balance, 250);
  assert.equal(db.ledger.length, 1);

  // Concurrent 23505 race rolls back savepoint cleanly and returns already_processed
  const raceDb = createFakeLoyaltyDb({
    loyaltyEnabled: true,
    forceOrderEarnRace: true,
  });
  const raceOrderId = randomUUID();
  const raced = await awardOrderLoyaltyPoints(raceDb.client, {
    orderId: raceOrderId,
    buyerEmail: "bob@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
    paymentChannel: "stripe",
  });
  assert.equal(raced.status, "already_processed");
});

test("clawbackOrderLoyaltyPoints recovers full points, clamps partial shortfalls at 0, handles zero-balance shortfalls safely, and is idempotent", async () => {
  const db = createFakeLoyaltyDb({ loyaltyEnabled: true });
  const order1 = randomUUID();
  const order2 = randomUUID();
  const order3 = randomUUID();

  // No points earned on unknown order
  const none = await clawbackOrderLoyaltyPoints(db.client, {
    orderId: randomUUID(),
  });
  assert.equal(none.status, "no_points_earned");

  // Award 300 pts on order1, then full clawback
  await awardOrderLoyaltyPoints(db.client, {
    orderId: order1,
    buyerEmail: "claire@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 3 }],
    paymentChannel: "stripe",
  });
  const full = await clawbackOrderLoyaltyPoints(db.client, { orderId: order1 });
  assert.equal(full.status, "clawed_back");
  assert.equal(full.clawbackDelta, -300);
  assert.equal(full.balanceAfter, 0);
  assert.equal(full.unrecoveredShortfall, 0);

  // Replay clawback is idempotent
  const replay = await clawbackOrderLoyaltyPoints(db.client, {
    orderId: order1,
  });
  assert.equal(replay.status, "already_processed");

  // Award 300 pts on order2, simulate spend down to 100 pts, then refund -> clamp to 0 with 200 shortfall in reason
  await awardOrderLoyaltyPoints(db.client, {
    orderId: order2,
    buyerEmail: "claire@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 3 }],
    paymentChannel: "stripe",
  });
  db.customers[0]!.points_balance = 100;
  const partial = await clawbackOrderLoyaltyPoints(db.client, {
    orderId: order2,
  });
  assert.equal(partial.status, "clawed_back");
  assert.equal(partial.clawbackDelta, -100);
  assert.equal(partial.balanceAfter, 0);
  assert.equal(partial.unrecoveredShortfall, 200);
  const partialRow = db.ledger.find(
    (r) => r.order_key === order2 && r.entry_type === "refund_clawback",
  );
  assert(partialRow);
  assert.match(partialRow.reason, /200/);

  // Award 200 pts on order3, drop balance to 0 -> zero_balance_shortfall without invalid 0-delta ledger insert
  await awardOrderLoyaltyPoints(db.client, {
    orderId: order3,
    buyerEmail: "claire@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 2 }],
    paymentChannel: "stripe",
  });
  db.customers[0]!.points_balance = 0;
  const zero = await clawbackOrderLoyaltyPoints(db.client, { orderId: order3 });
  assert.equal(zero.status, "zero_balance_shortfall");
  assert.equal(zero.clawbackDelta, 0);
  assert.equal(zero.balanceAfter, 0);
  assert.equal(zero.unrecoveredShortfall, 200);
});

test("getBuyerRewardsSummary is order-scoped without leaking PII or account data, and claimFreeBarVoucher atomically redeems 500 pts with replay", async () => {
  const db = createFakeLoyaltyDb({ loyaltyEnabled: true });
  const buyerHash = "b".repeat(64);
  const orderId = randomUUID();
  db.orders.push({
    order_key: orderId,
    buyer_hash: buyerHash,
    buyer_access_expires_at: new Date(Date.now() + 86_400_000),
    customer_id: null,
    customer_email_hash: null,
    state: "paid",
    created_at: new Date().toISOString(),
  });

  // Unenrolled buyer returns clean empty summary
  const emptySummary = await getBuyerRewardsSummary(db.pool, buyerHash, {
    siteOrigin: origin,
  });
  assert.equal(emptySummary.enrolled, false);
  assert.equal(emptySummary.pointsBalance, 0);
  assert.deepEqual(emptySummary.activeVouchers, []);

  // Award 400 pts (below 500 threshold)
  await awardOrderLoyaltyPoints(db.client, {
    orderId,
    buyerEmail: "secret.buyer@example.com",
    lines: [{ variantKey: "true-4oz-bar", quantity: 4 }],
    paymentChannel: "stripe",
  });

  // Insufficient points -> 409 INSUFFICIENT_POINTS
  await assert.rejects(
    () =>
      claimFreeBarVoucher(db.pool, {
        customerId: db.customers[0]!.customer_id,
        operationId: randomUUID(),
        siteOrigin: origin,
      }),
    (err: unknown) =>
      err instanceof LoyaltyBoundaryError &&
      err.status === 409 &&
      err.code === "INSUFFICIENT_POINTS",
  );

  // Add 150 pts via admin adjustment -> 550 pts total
  const adjustOp = randomUUID();
  const adjusted = await adjustCustomerLoyaltyPoints(db.pool, {
    customerId: db.customers[0]!.customer_id,
    pointsDelta: 150,
    reason: "Manual studio goodwill credit",
    actorId: "operator:test",
    operationId: adjustOp,
  });
  assert.equal(adjusted.balanceAfter, 550);
  assert.equal(adjusted.replayed, false);
  const adjustedReplay = await adjustCustomerLoyaltyPoints(db.pool, {
    customerId: db.customers[0]!.customer_id,
    pointsDelta: 150,
    reason: "Manual studio goodwill credit",
    actorId: "operator:test",
    operationId: adjustOp,
  });
  assert.equal(adjustedReplay.replayed, true);
  assert.equal(db.customers[0]!.points_balance, 550);

  // Claim 500-pt Free Bar voucher atomically
  const claimOp = randomUUID();
  const claimed = await claimFreeBarVoucher(db.pool, {
    customerId: db.customers[0]!.customer_id,
    operationId: claimOp,
    siteOrigin: origin,
  });
  assert.equal(claimed.replayed, false);
  assert.equal(claimed.pointsSpent, 500);
  assert.equal(claimed.pointsBalance, 50);
  assert.match(claimed.voucher.code, /^FREE-[A-Z0-9]{6}$/);
  assert.equal(claimed.voucher.source, "loyalty_500");
  assert.equal(claimed.voucher.kind, "free_bar");
  assert.equal(claimed.voucher.maxValueMinor, 1200);

  // Replay with same operationId returns exact voucher without second debit
  const replayed = await claimFreeBarVoucher(db.pool, {
    customerId: db.customers[0]!.customer_id,
    operationId: claimOp,
    siteOrigin: origin,
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.voucher.code, claimed.voucher.code);
  assert.equal(replayed.pointsBalance, 50);
  assert.equal(db.customers[0]!.points_balance, 50);

  // The buyer-cookie summary is order-scoped: no balance, vouchers, or ledger.
  const summary = await getBuyerRewardsSummary(db.pool, buyerHash, {
    siteOrigin: origin,
  });
  assert.equal(summary.enrolled, false);
  assert.equal(summary.pointsBalance, 0);
  assert.deepEqual(summary.activeVouchers, []);
  assert.deepEqual(summary.recentLedger, []);
  assert.equal(summary.referralCode, null);
  const serialized = JSON.stringify(summary);
  assert.doesNotMatch(serialized, /secret\.buyer@example\.com/i);
  assert.doesNotMatch(
    serialized,
    /email_normalized|email_hash|alias_guard_hash|customer_id/i,
  );
});

// =========================================================================
// 2. HTTP Endpoints: GET /api/rewards/summary & POST /api/rewards/claim
// =========================================================================

test("GET /api/rewards/summary returns 401 without buyer cookie, enforces origin/rate-limit, and returns no-store non-PII JSON for verified buyers", async () => {
  let summaryCalled = false;
  let allow = true;
  const deps: RewardsSummaryDependencies = {
    getOrigin: () => origin,
    allowAttempt: () => allow,
    async getSummary() {
      summaryCalled = true;
      return makeSummary(250, {
        activeVouchers: [
          {
            voucherId: randomUUID(),
            code: "FREE-7K4M9P",
            source: "loyalty_500",
            kind: "free_bar",
            maxValueMinor: 1200,
            percentBps: null,
            state: "active",
            expiresAt: null,
            createdAt: "2026-12-15T12:00:00.000Z",
          },
        ],
      });
    },
  };
  const handler = createRewardsSummaryHandler(deps);

  // Missing buyer cookie -> 401 + no-store + noindex
  const unauth = await handler(
    new Request(`${origin}/api/rewards/summary`, { method: "GET" }),
  );
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("cache-control"), "no-store");
  assert.equal(unauth.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(summaryCalled, false);

  // Wrong HTTP method -> 405
  const wrongMethod = await handler(
    new Request(`${origin}/api/rewards/summary`, {
      method: "POST",
      headers: buyerHeaders(origin),
    }),
  );
  assert.equal(wrongMethod.status, 405);

  // Bad origin -> 403
  const badOrigin = await handler(
    new Request(`${origin}/api/rewards/summary`, {
      method: "GET",
      headers: { ...buyerHeaders(origin), Origin: "https://evil.example" },
    }),
  );
  assert.equal(badOrigin.status, 403);

  // Rate limit -> 429 + Retry-After
  allow = false;
  const limited = await handler(
    new Request(`${origin}/api/rewards/summary`, {
      method: "GET",
      headers: buyerHeaders(origin),
    }),
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  allow = true;

  // Valid buyer cookie -> 200 with summary + csrfToken + no PII
  const okRes = await handler(
    new Request(`${origin}/api/rewards/summary`, {
      method: "GET",
      headers: buyerHeaders(origin),
    }),
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "no-store");
  assert.equal(okRes.headers.get("x-robots-tag"), "noindex, nofollow");
  const bodyText = await okRes.text();
  assert.doesNotMatch(
    bodyText,
    /email_normalized|email_hash|alias_guard_hash|customer_id/i,
  );
  const body = JSON.parse(bodyText) as BuyerRewardsSummary & {
    csrfToken: string;
  };
  assert.equal(body.enrolled, true);
  assert.equal(body.pointsBalance, 250);
  assert.equal(body.activeVouchers[0]!.code, "FREE-7K4M9P");
  assert.equal(typeof body.csrfToken, "string");
  assert.equal(body.csrfToken.length, 43);
});

test("POST /api/rewards/claim rejects buyer cookies, requires a member session, returns 409 on insufficient points, mints FREE-... voucher on 500 pts, and replays cleanly", async () => {
  const buyer = buyerHeaders(origin);
  const memberSession = {
    customerId: randomUUID(),
    csrfToken: "M".repeat(43),
  } as MemberSession;
  const headers = { "X-Member-CSRF": memberSession.csrfToken };
  let balance = 250;
  const claimedOps = new Map<string, ClaimFreeBarVoucherResult>();

  const deps: RewardsClaimDependencies = {
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    async requireMember() {
      return memberSession;
    },
    async claim({ customerId, operationId }) {
      assert.equal(customerId, memberSession.customerId);
      const existing = claimedOps.get(operationId);
      if (existing) return { ...existing, replayed: true };
      if (balance < 500) {
        throw new LoyaltyBoundaryError(
          409,
          "INSUFFICIENT_POINTS",
          "You need more Hive Points to claim a Free 4 oz Bar voucher.",
        );
      }
      balance -= 500;
      const result: ClaimFreeBarVoucherResult = {
        voucher: {
          voucherId: randomUUID(),
          code: "FREE-9M4K2P",
          source: "loyalty_500",
          kind: "free_bar",
          maxValueMinor: 1200,
          percentBps: null,
          state: "active",
          expiresAt: null,
          createdAt: "2026-12-15T12:00:00.000Z",
        },
        pointsSpent: 500,
        pointsBalance: balance,
        progress: computeHoneycombProgress(balance),
        entryId: randomUUID(),
        replayed: false,
      };
      claimedOps.set(operationId, result);
      return result;
    },
  };
  const handler = createRewardsClaimHandler(deps);
  const opId = randomUUID();

  // Missing member CSRF header or buyer cookie alone -> 403 MEMBER_REQUIRED
  for (const extra of [{}, buyer]) {
    const denied = await handler(
      new Request(`${origin}/api/rewards/claim`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...extra,
        },
        body: JSON.stringify({ operationId: opId }),
      }),
    );
    assert.equal(denied.status, 403);
    assert.equal(
      ((await denied.json()) as { error: { code: string } }).error.code,
      "MEMBER_REQUIRED",
    );
  }
  assert.equal(balance, 250);

  // Invalid operationId -> 400
  const badOp = await handler(
    new Request(`${origin}/api/rewards/claim`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ operationId: "not-a-uuid" }),
    }),
  );
  assert.equal(badOp.status, 400);

  // Insufficient points (< 500) -> 409 INSUFFICIENT_POINTS
  const lowPoints = await handler(
    new Request(`${origin}/api/rewards/claim`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ operationId: opId }),
    }),
  );
  assert.equal(lowPoints.status, 409);
  assert.equal(
    ((await lowPoints.json()) as { error: { code: string } }).error.code,
    "INSUFFICIENT_POINTS",
  );

  // 500 pts atomic claim -> 201 + FREE-... voucher
  balance = 500;
  const claimed = await handler(
    new Request(`${origin}/api/rewards/claim`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ operationId: opId }),
    }),
  );
  assert.equal(claimed.status, 201);
  assert.equal(claimed.headers.get("cache-control"), "no-store");
  const claimedBody = (await claimed.json()) as ClaimFreeBarVoucherResult;
  assert.equal(claimedBody.voucher.code, "FREE-9M4K2P");
  assert.equal(claimedBody.pointsSpent, 500);
  assert.equal(claimedBody.pointsBalance, 0);
  assert.equal(claimedBody.replayed, false);

  // Replay with same operationId -> 200 with exact same voucher
  const replay = await handler(
    new Request(`${origin}/api/rewards/claim`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ operationId: opId }),
    }),
  );
  assert.equal(replay.status, 200);
  const replayBody = (await replay.json()) as ClaimFreeBarVoucherResult;
  assert.equal(replayBody.voucher.code, "FREE-9M4K2P");
  assert.equal(replayBody.replayed, true);
});

// =========================================================================
// 3. HoneycombRewardsCard AstroContainer Tests (0, 50, 250, 500 pts + FTC)
// =========================================================================

test("HoneycombRewardsCard renders crisp 5-cell inline SVG across 0, 50 (endowed), 250, and 500 pts with vouchers and FTC disclosure", async () => {
  // 0 pts: 5 empty dashed cells, Claim disabled
  const zeroHtml = await (
    await renderAstro("src/components/HoneycombRewardsCard.astro", {
      props: { summary: makeSummary(0), mode: "portal" },
    })
  ).text();
  assert.match(
    zeroHtml,
    /<svg\b[^>]*role="img"[^>]*aria-label="[^"]*0 of 500 Hive Points/,
  );
  assert.equal((zeroHtml.match(/data-cell-fill="empty"/g) ?? []).length, 5);
  assert.match(zeroHtml, /stroke-dasharray=/);
  assert.match(zeroHtml, /FREE 4 oz/);
  assert.match(zeroHtml, /data-rewards-claim[^>]*disabled/);

  // 50 pts (Endowed Progress): Cell 0 partial, Cells 1-4 empty, Endowed Progress label
  const endowedHtml = await (
    await renderAstro("src/components/HoneycombRewardsCard.astro", {
      props: { summary: makeSummary(50), mode: "portal" },
    })
  ).text();
  assert.equal(
    (endowedHtml.match(/data-cell-fill="partial"/g) ?? []).length,
    1,
  );
  assert.equal((endowedHtml.match(/data-cell-fill="empty"/g) ?? []).length, 4);
  assert.match(endowedHtml, /Endowed Progress/i);
  assert.match(endowedHtml, /data-rewards-claim[^>]*disabled/);

  // 250 pts: 2 full, 1 partial, 2 empty
  const midHtml = await (
    await renderAstro("src/components/HoneycombRewardsCard.astro", {
      props: { summary: makeSummary(250), mode: "portal" },
    })
  ).text();
  assert.equal((midHtml.match(/data-cell-fill="full"/g) ?? []).length, 2);
  assert.equal((midHtml.match(/data-cell-fill="partial"/g) ?? []).length, 1);
  assert.equal((midHtml.match(/data-cell-fill="empty"/g) ?? []).length, 2);
  assert.match(midHtml, /250 \/ 500 Hive Points/);

  // 500 pts: 5 full cells, enabled Claim button, active voucher Copy + Apply, Referral link + FTC disclosure
  const readyHtml = await (
    await renderAstro("src/components/HoneycombRewardsCard.astro", {
      props: {
        summary: makeSummary(500, {
          activeVouchers: [
            {
              voucherId: randomUUID(),
              code: "FREE-8N3K5Q",
              source: "loyalty_500",
              kind: "free_bar",
              maxValueMinor: 1200,
              percentBps: null,
              state: "active",
              expiresAt: null,
              createdAt: "2026-12-15T12:00:00.000Z",
            },
          ],
          recentLedger: [
            {
              entryId: randomUUID(),
              pointsDelta: 100,
              balanceAfter: 500,
              entryType: "order_earn",
              reason: "Order #1001",
              createdAt: "2026-12-15T12:00:00.000Z",
            },
          ],
        }),
        mode: "portal",
      },
    })
  ).text();
  assert.equal((readyHtml.match(/data-cell-fill="full"/g) ?? []).length, 5);
  assert.doesNotMatch(readyHtml, /data-rewards-claim[^>]*disabled/);
  assert.match(readyHtml, /FREE-8N3K5Q/);
  assert.match(readyHtml, /data-copy-voucher="FREE-8N3K5Q"/);
  assert.match(readyHtml, /data-apply-voucher="FREE-8N3K5Q"/);
  assert.match(readyHtml, /https:\/\/thetruehive\.com\/r\/HIVE-7K4M/);
  assert.match(
    readyHtml.replace(/\s+/g, " "),
    /Friends get 25% off their first bar — and you earn a free bar when they order/i,
  );
  assert.doesNotMatch(readyHtml, /csrfToken/);
});

// =========================================================================
// 4. /rewards & /checkout/return AstroContainer Page Tests
// =========================================================================

test("/rewards sets no-store + noindex, renders non-PII fallback without cookie, and renders live Honeycomb card for verified buyers", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/auth/member.ts": `
        export function getMemberFirebaseWebConfig() {
          return { enabled: true, apiKey: "test-key", authDomain: "test.firebaseapp.com", projectId: "test-project" };
        }
        export async function readMemberSession() { return null; }
      `,
      "/server/growth/loyalty.ts": `
        import { computeHoneycombProgress, DEFAULT_LOYALTY_POLICY } from ${JSON.stringify(new URL("src/domain/loyalty.ts", root).href)};
        export async function getBuyerRewardsSummary() {
          return {
            enrolled: true,
            loyaltyEnabled: true,
            pointsBalance: 350,
            policy: DEFAULT_LOYALTY_POLICY,
            freeBarMaxValueMinor: 1200,
            progress: computeHoneycombProgress(350),
            referralCode: "HIVE-ABCD",
            referralUrl: "https://thetruehive.com/r/HIVE-ABCD",
            activeVouchers: [],
            recentLedger: []
          };
        }
        export async function getCustomerRewardsSummaryById() {
          return getBuyerRewardsSummary();
        }
      `,
    },
  };

  // Without buyer cookie: non-PII fallback + how-it-works + D15 magic-link placeholder
  const guestRes = await renderAstro("src/pages/rewards.astro", {
    url: "/rewards",
    overrides,
  });
  assert.equal(guestRes.status, 200);
  assert.equal(guestRes.headers.get("cache-control"), "no-store");
  assert.equal(guestRes.headers.get("x-robots-tag"), "noindex, nofollow");
  const guestHtml = await guestRes.text();
  assert.match(guestHtml, /100/);
  assert.match(guestHtml, /500/);
  assert.match(guestHtml, /\+50/);
  assert.match(guestHtml, /data-rewards-magic-link-boundary/);
  assert.doesNotMatch(guestHtml, /HIVE-ABCD/);

  // With valid buyer cookie: live Honeycomb progress + referral link
  const buyerRes = await renderAstro("src/pages/rewards.astro", {
    url: "/rewards",
    headers: { Cookie: buyerHeaders(origin).Cookie! },
    overrides,
  });
  assert.equal(buyerRes.status, 200);
  assert.equal(buyerRes.headers.get("cache-control"), "no-store");
  assert.equal(buyerRes.headers.get("x-robots-tag"), "noindex, nofollow");
  const buyerHtml = await buyerRes.text();
  assert.match(buyerHtml, /350 \/ 500 Hive Points/);
  assert.match(buyerHtml, /https:\/\/thetruehive\.com\/r\/HIVE-ABCD/);
  assert.match(buyerHtml, /data-rewards-claim/);
});

test("/checkout/return mounts HoneycombRewardsCard for verified buyers with loyalty account or paid order and hides it for anonymous visitors", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/auth/member.ts":
        "export async function readMemberSession() { return null; }",
      "/server/pickup/buyer.ts": `export async function readBuyerOrders() {
        return [{ id: "11111111-1111-4111-8111-111111111111", state: "paid", locationKey: "madisonville", revision: 1, createdAt: "2026-12-15T12:00:00.000Z", reconciliationReason: null }];
      }`,
      "/server/growth/loyalty.ts": `
        import { computeHoneycombProgress, DEFAULT_LOYALTY_POLICY } from ${JSON.stringify(new URL("src/domain/loyalty.ts", root).href)};
        export async function getCustomerRewardsSummaryById() {
          throw new Error("no member session in this test");
        }
        export async function getBuyerRewardsSummary() {
          return {
            enrolled: true,
            loyaltyEnabled: true,
            pointsBalance: 100,
            policy: DEFAULT_LOYALTY_POLICY,
            freeBarMaxValueMinor: 1200,
            progress: computeHoneycombProgress(100),
            referralCode: "HIVE-RET1",
            referralUrl: "https://thetruehive.com/r/HIVE-RET1",
            activeVouchers: [],
            recentLedger: []
          };
        }
      `,
    },
  };

  // Anonymous visit: no rewards card mounted
  const anonHtml = await (
    await renderAstro("src/pages/checkout/return.astro", {
      url: "/checkout/return",
      overrides,
    })
  ).text();
  assert.doesNotMatch(anonHtml, /data-rewards-root/);

  // Verified buyer visit: HoneycombRewardsCard mounted below pickup section with no embedded csrfToken
  const buyerHtml = await (
    await renderAstro("src/pages/checkout/return.astro", {
      url: "/checkout/return",
      headers: { Cookie: buyerHeaders(origin).Cookie! },
      overrides,
    })
  ).text();
  assert.match(buyerHtml, /data-pickup-mode="customer"/);
  assert.match(buyerHtml, /data-rewards-root/);
  assert.match(buyerHtml, /100 \/ 500 Hive Points/);
  assert.match(buyerHtml, /https:\/\/thetruehive\.com\/r\/HIVE-RET1/);
  assert.doesNotMatch(buyerHtml, /csrfToken/);
});

test("/checkout/return shows a buyer-cookie guest only the points earned on their own order, with no balance, voucher, or claim", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/auth/member.ts":
        "export async function readMemberSession() { return null; }",
      "/server/pickup/buyer.ts": `export async function readBuyerOrders() {
        return [{ id: "11111111-1111-4111-8111-111111111111", state: "paid", locationKey: "madisonville", revision: 1, createdAt: "2026-12-15T12:00:00.000Z", reconciliationReason: null }];
      }`,
      "/server/growth/loyalty.ts": `
        import { computeHoneycombProgress, DEFAULT_LOYALTY_POLICY } from ${JSON.stringify(new URL("src/domain/loyalty.ts", root).href)};
        export async function getCustomerRewardsSummaryById() {
          throw new Error("no member session in this test");
        }
        export async function getBuyerRewardsSummary() {
          return {
            enrolled: false,
            loyaltyEnabled: true,
            pointsBalance: 0,
            policy: DEFAULT_LOYALTY_POLICY,
            freeBarMaxValueMinor: 1200,
            progress: computeHoneycombProgress(0),
            referralCode: null,
            referralUrl: null,
            activeVouchers: [],
            recentLedger: [],
            orderPointsEarned: 300
          };
        }
      `,
    },
  };
  const html = await (
    await renderAstro("src/pages/checkout/return.astro", {
      url: "/checkout/return",
      headers: { Cookie: buyerHeaders(origin).Cookie! },
      overrides,
    })
  ).text();
  assert.match(html, /data-rewards-scope="order"/);
  assert.match(html, /You earned 300 Hive Points on this order/);
  assert.match(html, /Sign in to Hive Rewards/);
  assert.doesNotMatch(html, /data-rewards-claim/);
  assert.doesNotMatch(html, /data-rewards-vouchers-section/);
  assert.doesNotMatch(html, /\/ 500 Hive Points/);
});

test("/checkout/return gives a signed-in member their own account card even when a buyer cookie is present", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/auth/member.ts": `export async function readMemberSession() {
        return { customerId: "22222222-2222-4222-8222-222222222222", csrfToken: "member-csrf" };
      }`,
      "/server/pickup/buyer.ts": `export async function readBuyerOrders() {
        return [{ id: "11111111-1111-4111-8111-111111111111", state: "paid", locationKey: "madisonville", revision: 1, createdAt: "2026-12-15T12:00:00.000Z", reconciliationReason: null }];
      }`,
      "/server/growth/loyalty.ts": `
        import { computeHoneycombProgress, DEFAULT_LOYALTY_POLICY } from ${JSON.stringify(new URL("src/domain/loyalty.ts", root).href)};
        const base = { loyaltyEnabled: true, policy: DEFAULT_LOYALTY_POLICY, freeBarMaxValueMinor: 1200, activeVouchers: [], recentLedger: [] };
        export async function getCustomerRewardsSummaryById() {
          return { ...base, enrolled: true, pointsBalance: 550, progress: computeHoneycombProgress(550), referralCode: "HIVE-MEM1", referralUrl: "https://thetruehive.com/r/HIVE-MEM1" };
        }
        export async function getBuyerRewardsSummary() {
          return { ...base, enrolled: false, pointsBalance: 0, progress: computeHoneycombProgress(0), referralCode: null, referralUrl: null, orderPointsEarned: 300 };
        }
      `,
    },
  };
  const html = await (
    await renderAstro("src/pages/checkout/return.astro", {
      url: "/checkout/return",
      headers: { Cookie: buyerHeaders(origin).Cookie! },
      overrides,
    })
  ).text();
  assert.match(html, /data-rewards-root/);
  assert.doesNotMatch(html, /data-rewards-scope="order"/);
  assert.match(html, /HIVE-MEM1/);
  assert.match(html, /500 \/ 500 Hive Points|550/);
});

// =========================================================================
// 5. Client Helpers & Stand Sales Optional customerEmail Tests
// =========================================================================

test("rewards client helper stores pending promo code in sessionStorage and generates matching honeycomb SVG", () => {
  assert.equal(PENDING_PROMO_STORAGE_KEY, "true-hive:pending-promo-code");
  const map = new Map<string, string>();
  const ok = storePendingPromoCode(" free-7k4m9p ", {
    setItem(key, value) {
      map.set(key, value);
    },
  });
  assert.equal(ok, true);
  assert.equal(map.get("true-hive:pending-promo-code"), "FREE-7K4M9P");

  const failSafe = storePendingPromoCode("FREE-7K4M9P", {
    setItem() {
      throw new Error("QuotaExceeded");
    },
  });
  assert.equal(failSafe, false);

  const svg50 = buildHoneycombSvgMarkup(computeHoneycombProgress(50), "test");
  assert.match(svg50, /data-cell-fill="partial"/);
  assert.match(svg50, /stroke-dasharray=/);
  assert.match(svg50, /50 of 500 Hive Points/);
});

test("/inventory/sales renders optional Customer email (for Hive Points) input and record_stand_sale awards loyalty points in-transaction", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/commerce/reconcile-scheduler.ts":
        "export async function countOrderAlerts() { return 0; }",
      "/server/inventory/maker.ts": `export async function getMakerWorkspace() {
        return {
          supplies: [],
          variants: [{ key: "true-4oz-bar", productKey: "the-true-soap", title: "The True Soap", label: "4 oz Bar", sku: "TH-1", recipeBarEquivalent: 1 }],
          products: [{ key: "the-true-soap", title: "The True Soap" }],
          locations: [{ key: "studio", name: "Madisonville Studio" }],
          recipes: [],
          batches: [],
          curingBatches: [],
          sales: [],
          movements: []
        };
      }`,
    },
  };

  const salesHtml = await (
    await renderAstro("src/pages/inventory/sales/index.astro", {
      url: "/inventory/sales",
      authorized: true,
      overrides,
    })
  ).text();
  assert.match(salesHtml, /Customer email for Hive Points/i);
  assert.match(salesHtml, /<input[^>]*name="customerEmail"[^>]*type="email"/i);

  // Anonymous stand sale (omitting customerEmail) continues to work identically
  const db = createFakeLoyaltyDb({ loyaltyEnabled: true });
  const anonSale = await makerWrite(
    db.pool,
    "record_stand_sale",
    {
      operationId: randomUUID(),
      locationKey: "studio",
      channel: "farm_stand",
      saleDate: "2026-12-15",
      lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
    },
    "operator:test",
  );
  assert.equal(anonSale.replayed, false);
  assert.equal(db.customers.length, 0);
  assert.equal(db.ledger.length, 0);

  // Stand sale with invalid customerEmail fails closed with 400 INVALID_INPUT before mutating stock
  await assert.rejects(
    () =>
      makerWrite(
        db.pool,
        "record_stand_sale",
        {
          operationId: randomUUID(),
          locationKey: "studio",
          channel: "farm_stand",
          saleDate: "2026-12-15",
          customerEmail: "not-a-valid-email",
          lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
        },
        "operator:test",
      ),
    (err: unknown) =>
      err instanceof AdminError &&
      err.status === 400 &&
      err.code === "INVALID_INPUT",
  );

  // Stand sale with valid customerEmail awards Hive Points in the same transaction
  const loyaltySaleOp = randomUUID();
  const loyaltySale = await makerWrite(
    db.pool,
    "record_stand_sale",
    {
      operationId: loyaltySaleOp,
      locationKey: "studio",
      channel: "farmers_market",
      saleDate: "2026-12-15",
      customerEmail: "Market.Shopper@Example.com",
      lines: [
        { variantKey: "true-4oz-bar", quantity: 2 },
        { variantKey: "true-1oz-wolf", quantity: 1 },
      ],
    },
    "operator:test",
  );
  assert.equal(loyaltySale.replayed, false);
  assert.equal(db.customers.length, 1);
  assert.equal(db.customers[0]!.email_normalized, "market.shopper@example.com");
  assert.equal(db.customers[0]!.points_balance, 250);
  assert.equal(db.ledger.length, 1);
  assert.equal(db.ledger[0]!.entry_type, "stand_sale_earn");

  // Direct awardStandSaleLoyaltyPoints skips blank email and rejects malformed email
  const blank = await awardStandSaleLoyaltyPoints(db.client, {
    saleId: randomUUID(),
    buyerEmail: "   ",
    lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
  });
  assert.equal(blank.status, "skipped");
});
