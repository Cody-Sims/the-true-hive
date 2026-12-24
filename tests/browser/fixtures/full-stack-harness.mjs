import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { Pool } from "pg";
import Stripe from "stripe";
import { migrateDatabase } from "../../../scripts/migrate.mjs";
import { assertLocalTestDatabase } from "../../../scripts/assert-local-test-database.mjs";

// Separate loopback workflow E2E & local preview fixture — never imported by
// production code, dist-site, or GitHub Pages.
if (process.env["NODE_ENV"] !== "test") {
  throw new Error(
    "full-stack-harness.mjs is strictly restricted to NODE_ENV=test loopback runs.",
  );
}

const PORT = Number(process.env["PORT"] ?? "4329");
const ORIGIN = `http://127.0.0.1:${PORT}`;
// Never fall back to DATABASE_URL: a developer shell may point it at a hosted database.
const DB_URL = assertLocalTestDatabase(
  process.env["TEST_DATABASE_URL"] ??
    "postgresql://true_hive_test:ci-test-fixture@127.0.0.1:54329/true_hive_test",
);
const WEBHOOK_SECRET =
  process.env["STRIPE_WEBHOOK_SECRET"] ?? "whsec_localLoopbackTestSecret123456";
const ADMIN_UID = "local-preview-admin-uid";
const ADMIN_SESSION_COOKIE = "dev-hive-admin";
const STRIPE_API_VERSION = "2026-10-28.endive";
const SEED_DEMO =
  process.argv.includes("--seed-demo") || process.env["SEED_DEMO"] === "1";
const LOCATION_KEY = process.env["CHECKOUT_LOCATION_KEY"] ?? "madisonville";

// Configure runtime env before importing dist-site chunks.
process.env["ASTRO_NODE_AUTOSTART"] = "disabled";
process.env["HOST"] = "127.0.0.1";
process.env["PORT"] = String(PORT);
process.env["SITE_URL"] = ORIGIN;
process.env["SITE_INDEXABLE"] = "false";
process.env["CATALOG_SOURCE"] = "database";
process.env["DATABASE_TLS"] = "disable";
process.env["DATABASE_URL"] = DB_URL;
process.env["ADMIN_DATABASE_URL"] = DB_URL;
process.env["MIGRATION_DATABASE_URL"] =
  `${DB_URL}?application_name=migration-owner`;
process.env["STOREFRONT_LOCATION_KEY"] = LOCATION_KEY;
process.env["INVENTORY_ENABLED"] = "true";
process.env["ADMIN_CSRF_SECRET"] =
  process.env["ADMIN_CSRF_SECRET"] ?? randomBytes(32).toString("base64");
process.env["FIREBASE_PROJECT_ID"] = "true-hive-inventory";
process.env["FIREBASE_WEB_API_KEY"] = "AIzaSyLocalTestHarnessKey000000000000";
process.env["FIREBASE_SERVICE_ACCOUNT_JSON"] = JSON.stringify({
  type: "service_account",
  project_id: "true-hive-inventory",
  client_email: "local-harness@true-hive-inventory.iam.gserviceaccount.com",
  private_key:
    "-----BEGIN PRIVATE KEY-----\nLOCAL_TEST_ONLY\n-----END PRIVATE KEY-----\n",
});
// Only the compiled test shim below can enable photos, never ambient config.
process.env["PRODUCT_IMAGES_ENABLED"] = "false";
process.env["CHECKOUT_MODE"] = "stripe-test";
process.env["CHECKOUT_LOCATION_KEY"] = LOCATION_KEY;
process.env["STRIPE_SECRET_KEY"] = "rk_test_localLoopbackTestKey1234567890";
process.env["STRIPE_WEBHOOK_SECRET"] = WEBHOOK_SECRET;
process.env["STRIPE_TAX_ENABLED"] = "false";

const stripeSdk = new Stripe(process.env["STRIPE_SECRET_KEY"], {
  apiVersion: STRIPE_API_VERSION,
  telemetry: false,
});

// In-memory Loopback Stripe state (sessions, coupons, payment intents)
const stripeStore = {
  coupons: new Map(),
  sessions: new Map(),
  sessionsByOrder: new Map(),
  paymentIntents: new Map(),
};

function createLoopbackStripeProvider() {
  return {
    webhooks: {
      constructEvent: (...args) => stripeSdk.webhooks.constructEvent(...args),
    },
    coupons: {
      async create(input, options) {
        const key = options?.idempotencyKey ?? randomUUID();
        if (stripeStore.coupons.has(key)) return stripeStore.coupons.get(key);
        const coupon = {
          id: `cpn_test_${randomBytes(6).toString("hex")}`,
          object: "coupon",
          livemode: false,
          amount_off: input.amount_off,
          currency: input.currency,
          duration: input.duration,
          name: input.name ?? "Discount",
          valid: true,
          metadata: input.metadata ?? {},
        };
        stripeStore.coupons.set(key, coupon);
        stripeStore.coupons.set(coupon.id, coupon);
        return coupon;
      },
    },
    checkout: {
      sessions: {
        async create(input, options) {
          const idem = options?.idempotencyKey ?? randomUUID();
          if (stripeStore.sessionsByOrder.has(idem)) {
            return stripeStore.sessionsByOrder.get(idem);
          }
          const id = `cs_test_${randomBytes(10).toString("hex")}`;
          const piId = `pi_test_${randomBytes(10).toString("hex")}`;
          let discountRemaining = 0;
          if (Array.isArray(input.discounts) && input.discounts[0]?.coupon) {
            const coupon = stripeStore.coupons.get(input.discounts[0].coupon);
            if (coupon?.amount_off) discountRemaining = coupon.amount_off;
          }
          const rawItems = (input.line_items ?? []).map((item) => {
            const qty = item.quantity ?? 1;
            const unit = item.price_data?.unit_amount ?? 0;
            const lineSubtotal = qty * unit;
            return { item, qty, unit, lineSubtotal };
          });
          const subtotal = rawItems.reduce((sum, r) => sum + r.lineSubtotal, 0);
          let allocatedDiscount = 0;
          const lineItemsData = rawItems.map((entry, idx) => {
            const isLast = idx === rawItems.length - 1;
            const lineDiscount =
              discountRemaining === 0
                ? 0
                : isLast
                  ? discountRemaining - allocatedDiscount
                  : Math.min(
                      entry.lineSubtotal,
                      Math.round(
                        (discountRemaining * entry.lineSubtotal) / subtotal,
                      ),
                    );
            allocatedDiscount += lineDiscount;
            return {
              id: `li_test_${randomBytes(4).toString("hex")}`,
              object: "item",
              currency: "usd",
              quantity: entry.qty,
              amount_subtotal: entry.lineSubtotal,
              amount_discount: lineDiscount,
              amount_tax: 0,
              amount_total: entry.lineSubtotal - lineDiscount,
              price: {
                id: `price_test_${randomBytes(4).toString("hex")}`,
                object: "price",
                livemode: false,
                currency: "usd",
                unit_amount: entry.unit,
                type: "one_time",
                billing_scheme: "per_unit",
                product: {
                  id: `prod_test_${randomBytes(4).toString("hex")}`,
                  object: "product",
                  deleted: false,
                  livemode: false,
                  name: entry.item.price_data?.product_data?.name ?? "Item",
                  metadata: entry.item.price_data?.product_data?.metadata ?? {},
                },
              },
            };
          });
          const total = subtotal - discountRemaining;
          const session = {
            id,
            object: "checkout.session",
            livemode: false,
            mode: "payment",
            status: "open",
            payment_status: "unpaid",
            payment_intent: piId,
            client_reference_id: input.client_reference_id,
            metadata: input.metadata ?? {},
            currency: "usd",
            amount_subtotal: subtotal,
            amount_total: total,
            expires_at: input.expires_at,
            url: `https://checkout.stripe.com/c/pay/${id}`,
            allowed_payment_method_types: ["card"],
            payment_method_types: ["card"],
            automatic_tax: { enabled: false, status: null },
            total_details: {
              amount_discount: discountRemaining,
              amount_shipping: 0,
              amount_tax: 0,
            },
            customer_details: null,
            customer_email: null,
            line_items: {
              object: "list",
              has_more: false,
              data: lineItemsData,
            },
          };
          stripeStore.sessions.set(id, session);
          stripeStore.sessionsByOrder.set(idem, session);
          stripeStore.paymentIntents.set(piId, {
            id: piId,
            object: "payment_intent",
            livemode: false,
            metadata:
              input.payment_intent_data?.metadata ?? input.metadata ?? {},
          });
          return session;
        },
        async retrieve(id) {
          const session = stripeStore.sessions.get(id);
          if (!session) throw new Error(`Unknown session ${id}`);
          return structuredClone(session);
        },
        async listLineItems(id) {
          const session = stripeStore.sessions.get(id);
          if (!session) throw new Error(`Unknown session ${id}`);
          return structuredClone(session.line_items);
        },
        async expire(id) {
          const session = stripeStore.sessions.get(id);
          if (!session) throw new Error(`Unknown session ${id}`);
          if (session.status === "open") {
            session.status = "expired";
            session.payment_status = "unpaid";
          }
          return structuredClone(session);
        },
      },
    },
    paymentIntents: {
      async retrieve(id) {
        const intent = stripeStore.paymentIntents.get(id);
        if (!intent) throw new Error(`Unknown payment_intent ${id}`);
        return structuredClone(intent);
      },
    },
  };
}

// Expose loopback hooks via Symbol.for (used ONLY by our Node registerHooks shim below)
const TEST_STRIPE_SYMBOL = Symbol.for("true-hive:loopback-stripe-provider");
const TEST_AUTH_SYMBOL = Symbol.for("true-hive:loopback-admin-firebase");
const TEST_PHOTO_SYMBOL = Symbol.for("true-hive:loopback-photo-storage");
const PHOTO_PROJECT = "loopback-photos";
const PHOTO_BUCKET = "loopback-product-photos";
const photoObjects = new Map();
const photoStorageModule = `data:text/javascript,${encodeURIComponent(
  `export const Storage = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(TEST_PHOTO_SYMBOL))})];`,
)}`;

function photoObjectError(code) {
  return Object.assign(new Error("Loopback photo object operation failed."), {
    code,
  });
}

globalThis[TEST_PHOTO_SYMBOL] = class LoopbackPhotoStorage {
  constructor({ projectId }) {
    if (projectId !== PHOTO_PROJECT) throw photoObjectError(503);
  }

  bucket(name) {
    if (name !== PHOTO_BUCKET) throw photoObjectError(503);
    return {
      file(key, { generation } = {}) {
        function readObject() {
          const entry = photoObjects.get(key);
          if (
            !entry ||
            (generation && entry.metadata.generation !== generation)
          )
            throw photoObjectError(404);
          return entry;
        }

        return {
          async save(data, options) {
            if (options.preconditionOpts?.ifGenerationMatch !== 0)
              throw photoObjectError(503);
            if (photoObjects.has(key)) throw photoObjectError(412);
            photoObjects.set(key, {
              data: Buffer.from(data),
              metadata: {
                ...structuredClone(options.metadata),
                size: String(data.length),
                generation: "1",
              },
            });
          },
          async getMetadata() {
            return [structuredClone(readObject().metadata)];
          },
          createReadStream({ start, end }) {
            return Readable.from([readObject().data.subarray(start, end + 1)]);
          },
        };
      },
    };
  }
};
globalThis[TEST_STRIPE_SYMBOL] = createLoopbackStripeProvider();
globalThis[TEST_AUTH_SYMBOL] = {
  async verifyIdToken(token) {
    if (typeof token === "string" && token.startsWith("local-member-token:")) {
      const parts = token.slice("local-member-token:".length).split("|");
      const email = (parts[0] ?? "member.demo@example.com")
        .trim()
        .toLowerCase();
      const name = (parts[1] ?? "Casey").trim() || "Casey";
      const uidHash = createHash("sha256")
        .update(email)
        .digest("hex")
        .slice(0, 16);
      return {
        uid: `local-member-${uidHash}`,
        aud: "true-hive-inventory",
        iss: "https://securetoken.google.com/true-hive-inventory",
        email,
        email_verified: true,
        name,
        auth_time: Math.floor(Date.now() / 1000),
        firebase: { sign_in_provider: "google.com" },
      };
    }
    if (token !== "local-preview-id-token") throw new Error("Invalid token");
    return {
      uid: ADMIN_UID,
      aud: "true-hive-inventory",
      iss: "https://securetoken.google.com/true-hive-inventory",
      email_verified: true,
      auth_time: Math.floor(Date.now() / 1000),
      firebase: {
        sign_in_provider: "google.com",
        sign_in_second_factor: "totp",
      },
    };
  },
  async createSessionCookie(token) {
    if (token !== "local-preview-id-token") throw new Error("Invalid token");
    return `local-session-${randomBytes(16).toString("hex")}`;
  },
  async verifySessionCookie(cookie) {
    if (typeof cookie !== "string" || !cookie.startsWith("local-session-")) {
      throw new Error("Invalid session cookie");
    }
    return {
      uid: ADMIN_UID,
      aud: "true-hive-inventory",
      iss: "https://session.firebase.google.com/true-hive-inventory",
      email_verified: true,
      auth_time: Math.floor(Date.now() / 1000),
      firebase: {
        sign_in_provider: "google.com",
        sign_in_second_factor: "totp",
      },
    };
  },
};

// Intercept compiled modules in memory; run the real photo adapter without the cloud SDK.
// Load sharp before registering hooks so Node can resolve its circular CJS dependencies.
await import("sharp");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "@google-cloud/storage" &&
      context.parentURL?.includes("/dist-site/server/")
    ) {
      return { url: photoStorageModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.endsWith("/dist-site/server/entry.mjs")) {
      const raw =
        typeof result.source === "string"
          ? result.source
          : Buffer.from(result.source).toString("utf8");
      const patched = raw.replace(
        `"allowedDomains":[`,
        `"allowedDomains":[{"hostname":"127.0.0.1","protocol":"http","port":"${PORT}"},{"hostname":"localhost","protocol":"http","port":"${PORT}"},`,
      );
      return { ...result, source: patched };
    }
    if (!url.includes("/dist-site/server/chunks/")) return result;
    const raw =
      typeof result.source === "string"
        ? result.source
        : Buffer.from(result.source).toString("utf8");

    if (raw.includes("function readProductImagesConfig(")) {
      const signature =
        "function readProductImagesConfig(environment = process.env) {";
      if (!raw.includes(signature))
        throw new Error("Cannot configure the loopback photo storage shim.");
      return {
        ...result,
        source: raw.replace(
          signature,
          `${signature}\nreturn ${JSON.stringify({
            enabled: true,
            auth: "service-account",
            projectId: PHOTO_PROJECT,
            bucket: PHOTO_BUCKET,
            credentials: null,
          })};`,
        ),
      };
    }
    if (
      raw.includes("function getAdminBoundary()") &&
      raw.includes("verifySessionCookie")
    ) {
      const patched = raw.replace(
        /\tasync function firebase\(\) \{[\s\S]*?\n\t\}/,
        `\tasync function firebase() {\n\t\treturn globalThis[Symbol.for("true-hive:loopback-admin-firebase")];\n\t}`,
      );
      return { ...result, source: patched };
    }
    if (raw.includes("function getAdminFirebase(")) {
      return {
        ...result,
        source: `export function getAdminFirebase() { return globalThis[Symbol.for("true-hive:loopback-admin-firebase")]; }\nexport { getAdminFirebase as t };\n`,
      };
    }
    if (raw.includes("function assertSameDatabaseTarget(")) {
      const patched = raw
        .replace(
          `environment["NODE_ENV"] === "development"`,
          `(environment["NODE_ENV"] === "development" || environment["NODE_ENV"] === "test")`,
        )
        .replace(
          `target(adminUrl, "verify-full")`,
          `target(adminUrl, publicTls)`,
        );
      return { ...result, source: patched };
    }
    if (raw.includes("function readCheckoutConfig(")) {
      const patched = raw
        .replace(
          `databaseOptions(environment["ADMIN_DATABASE_URL"] ?? "", "verify-full")`,
          `databaseOptions(environment["ADMIN_DATABASE_URL"] ?? "", site.databaseTls)`,
        )
        .replace(
          `origin.protocol !== "https:" || !origin.hostname.includes(".") || isIP(origin.hostname.replace(/^\\[|\\]$/g, "")) !== 0 || /(?:^|\\.)(?:localhost|local|internal)$/.test(origin.hostname) || origin.port`,
          `!(origin.protocol === "http:" && ["127.0.0.1", "localhost"].includes(origin.hostname))`,
        );
      return { ...result, source: patched };
    }
    if (raw.includes("function createStripeProvider(")) {
      const patched = raw.replace(
        /function createStripeProvider\(config\) \{[\s\S]*?\n\}/,
        `function createStripeProvider() { return globalThis[Symbol.for("true-hive:loopback-stripe-provider")]; }`,
      );
      return { ...result, source: patched };
    }
    return result;
  },
});

async function setupDatabase() {
  const pool = new Pool({ connectionString: DB_URL, ssl: false, max: 4 });
  try {
    await migrateDatabase(pool);
    // Ensure local preview admin membership exists
    await pool.query(
      `INSERT INTO admin_memberships (uid, active)
       VALUES ($1, true)
       ON CONFLICT (uid) DO UPDATE SET active = true`,
      [ADMIN_UID],
    );
    if (SEED_DEMO) {
      await seedDemoData(pool);
    }
  } finally {
    await pool.end();
  }
}

async function seedDemoData(pool) {
  // Enable purchases, loyalty, and referrals for local interactive exploration
  await pool.query(
    `UPDATE storefront_settings SET purchases_enabled = true, revision = revision + 1 WHERE id = 1`,
  );
  await pool.query(
    `UPDATE growth_settings
     SET loyalty_enabled = true,
         referrals_enabled = true,
         points_per_bar = 100,
         points_for_free_bar = 500,
         feedback_bonus_points = 50,
         referred_discount_bps = 2500,
         min_qualifying_referral_minor = 0,
         max_referral_rewards_per_month = 10,
         free_bar_max_value_minor = 1200,
         revision = revision + 1
     WHERE id = 1`,
  );
  // Storage location + pickup meetup site
  await pool.query(
    `INSERT INTO inventory_locations (location_key, name, active, pickup_enabled)
     VALUES ($1, 'Madisonville Studio', true, true)
     ON CONFLICT (location_key) DO NOTHING`,
    [LOCATION_KEY],
  );
  await pool.query(`UPDATE pickup_settings SET enabled = true WHERE id = 1`);
  await pool.query(
    `INSERT INTO pickup_sites (
       site_key, label, area, timezone, private_instructions, active,
       slot_minutes, capacity, notice_hours, horizon_days,
       reschedule_cutoff_hours, travel_buffer_minutes, weekly, exceptions
     ) VALUES (
       'us-411-madisonville', 'US-411 Madisonville Pickup', 'Madisonville, TN (US-411 corridor)',
       'America/New_York', 'Pull beside the cedar stand on US-411 and call upon arrival.', true,
       30, 3, 1, 14, 2, 15,
       '{"0":[],"1":[{"start":"09:00","end":"17:00"}],"2":[{"start":"09:00","end":"17:00"}],"3":[{"start":"09:00","end":"17:00"}],"4":[{"start":"09:00","end":"17:00"}],"5":[{"start":"09:00","end":"17:00"}],"6":[{"start":"10:00","end":"15:00"}]}'::jsonb,
       '{}'::jsonb
     ) ON CONFLICT (site_key) DO NOTHING`,
  );
  await pool.query(
    `INSERT INTO pickup_site_stock_locations (site_key, location_key)
     VALUES ('us-411-madisonville', $1)
     ON CONFLICT DO NOTHING`,
    [LOCATION_KEY],
  );

  // Raw supplies (The True Soap baseline oils & beeswax)
  const supplies = [
    ["avocado-oil", "Avocado Oil", "oil", 2_000_000, 400_000],
    ["palm-oil", "Palm Oil", "oil", 1_500_000, 300_000],
    ["coconut-oil", "Coconut Oil", "oil", 1_500_000, 300_000],
    ["castor-oil", "Castor Oil", "oil", 500_000, 100_000],
    ["local-beeswax", "Local Beeswax", "wax", 400_000, 80_000],
  ];
  for (const [key, name, cat, onHandMg, threshMg] of supplies) {
    await pool.query(
      `INSERT INTO supply_items (supply_key, name, category, on_hand_mg, preferred_unit, reorder_threshold_mg)
       VALUES ($1, $2, $3, $4, 'oz', $5)
       ON CONFLICT (supply_key) DO NOTHING`,
      [key, name, cat, onHandMg, threshMg],
    );
  }

  // Published Small-Batch Soaps & Scent/Format Variants
  const products = [
    [
      "the-true-soap",
      "the-true-soap",
      "The True Soap",
      "Signature small-batch distilled-water beeswax soap available in multiple scents and molds.",
      JSON.stringify([
        "Avocado Oil",
        "Distilled Water",
        "Palm Oil",
        "Coconut Oil",
        "Sodium Hydroxide",
        "Castor Oil",
        "Beeswax",
        "Fragrance or Essential Oil",
      ]),
      JSON.stringify({
        badge: "The Original Bar",
        hook: "Signature local beeswax bar in Vanilla & Tonka, Peppermint, or Cinnamon.",
        story:
          "Our original signature distilled-water bar uniting beekeeping and small-batch soapmaking — choose your favorite scent and bar mold.",
        notes: ["Local Beeswax", "Warm Vanilla", "Peppermint & Cinnamon"],
        scores: [82, 94, 92],
      }),
      [
        [
          "the-true-soap-4oz-bar",
          "TH-TRUE-VAN-4OZ",
          "Single 4 oz Bar",
          "Vanilla & Tonka",
          1200,
          1,
          24,
        ],
        [
          "the-true-soap-4oz-wolf",
          "TH-TRUE-VAN-WOLF",
          "4 oz Wolf Mold",
          "Vanilla & Tonka",
          1200,
          1,
          10,
        ],
        [
          "the-true-peppermint-4oz",
          "TH-TRUE-PEP-4OZ",
          "Single 4 oz Bar",
          "Peppermint",
          1200,
          1,
          18,
        ],
        [
          "the-true-peppermint-wolf",
          "TH-TRUE-PEP-WOLF",
          "4 oz Wolf Mold",
          "Peppermint",
          1200,
          1,
          8,
        ],
        [
          "the-true-cinnamon-4oz",
          "TH-TRUE-CIN-4OZ",
          "Single 4 oz Bar",
          "Cinnamon",
          1200,
          1,
          15,
        ],
      ],
    ],
    [
      "coconut-milk-delight",
      "coconut-milk-delight",
      "Coconut Milk Delight",
      "Warm Teawood coconut milk bar with shea and mango butter.",
      JSON.stringify([
        "Coconut Milk",
        "Avocado Oil",
        "Sweet Almond Oil",
        "Shea Butter",
        "Mango Butter",
        "Sodium Hydroxide",
        "Teawood Fragrance",
      ]),
      JSON.stringify({
        badge: "Creamiest Lather",
        hook: "Warm Teawood paired with rich coconut milk and shea & mango butters.",
        story:
          "Our richest everyday shower bar crafted with real coconut milk for cushiony lather.",
        notes: ["Warm Teawood", "Rich Coconut Milk", "Shea & Mango Butter"],
        scores: [95, 78, 84],
      }),
      [
        [
          "coconut-milk-4oz-bar",
          "TH-COCO-4OZ",
          "Single 4 oz Bar",
          null,
          1200,
          1,
          20,
        ],
        [
          "coconut-milk-4oz-wolf",
          "TH-COCO-WOLF",
          "4 oz Wolf Mold",
          null,
          1200,
          1,
          8,
        ],
      ],
    ],
    [
      "oat-honey-goat-milk",
      "oat-honey-goat-milk",
      "Oat & Honey Goat Milk",
      "Gentle unscented goat milk and colloidal oat bar.",
      JSON.stringify([
        "Goat Milk",
        "Olive Oil",
        "Coconut Oil",
        "Shea Butter",
        "Colloidal Oatmeal",
        "Local Honey",
        "Sodium Hydroxide",
      ]),
      JSON.stringify({
        badge: "Gentle Wash",
        hook: "Comforting goat milk, fine oats, and Madisonville honey.",
        story:
          "Crafted for sensitive hands and everyday family sinks with zero added fragrance.",
        notes: ["Creamy Goat Milk", "Fine Oats", "Raw Honey"],
        scores: [96, 86, 82],
      }),
      [
        [
          "oat-honey-goat-4oz",
          "TH-GOAT-OAT4",
          "Single 4 oz Bar",
          null,
          1200,
          1,
          14,
        ],
      ],
    ],
  ];

  for (const [
    key,
    slug,
    title,
    summary,
    ingredients,
    merchandising,
    variants,
  ] of products) {
    await pool.query(
      `INSERT INTO products (product_key, slug, title, summary, details, category, image_key, kind, published, ingredients, merchandising)
       VALUES ($1, $2, $3, $4, '["Small-batch cold-process soap poured in Madisonville, TN."]'::jsonb, 'soap', 'soap', 'active', true, $5::jsonb, $6::jsonb)
       ON CONFLICT (product_key) DO NOTHING`,
      [key, slug, title, summary, ingredients, merchandising],
    );
    let idx = 0;
    for (const [
      vKey,
      sku,
      label,
      scent,
      priceMinor,
      barEq,
      onHand,
    ] of variants) {
      await pool.query(
        `INSERT INTO product_variants (variant_key, product_key, sku, label, scent, price_minor, currency, active, display_order, recipe_bar_equivalent)
         VALUES ($1, $2, $3, $4, $5, $6, 'USD', true, $7, $8)
         ON CONFLICT (variant_key) DO NOTHING`,
        [vKey, key, sku, label, scent, priceMinor, idx++, barEq],
      );
      await pool.query(
        `INSERT INTO inventory_levels (variant_key, location_key, on_hand)
         VALUES ($1, $2, $3)
         ON CONFLICT (variant_key, location_key) DO NOTHING`,
        [vKey, LOCATION_KEY, onHand],
      );
    }
  }

  // Promotions: FIRST25 (25% off first order) + 3-for-$25 soap bundle
  await pool.query(
    `INSERT INTO promotions (promo_key, code, title, kind, percent_bps, eligible_category, first_order_only, active)
     VALUES ('first-bar-25', 'FIRST25', 'First Bar 25% Off', 'percent_off', 2500, 'soap', true, true)
     ON CONFLICT (promo_key) DO NOTHING`,
  );
  await pool.query(
    `INSERT INTO promotions (promo_key, code, title, kind, bundle_qty, bundle_price_minor, eligible_category, active)
     VALUES ('soap-bundle-3-for-25', NULL, '3-for-$25 Soap Bundle', 'bundle_fixed_price', 3, 2500, 'soap', true)
     ON CONFLICT (promo_key) DO NOTHING`,
  );

  // Demo Ambassador (HIVE-DEMO) & Demo Sample (SMP-DEMO)
  const ambEmail = "ambassador@example.com";
  const ambEmailHash = createHash("sha256")
    .update(`true-hive:customer-email:v1:${ambEmail}`)
    .digest("hex");
  const ambAliasHash = createHash("sha256")
    .update(`true-hive:customer-alias:v1:${ambEmail}`)
    .digest("hex");
  const ambId = randomUUID();
  await pool.query(
    `INSERT INTO customer_accounts (customer_id, email_normalized, email_hash, alias_guard_hash, display_first_name, referral_code, is_ambassador, points_balance)
     VALUES ($1, $2, $3, $4, 'Jordan', 'HIVE-DEMO', true, 500)
     ON CONFLICT (email_hash) DO NOTHING`,
    [ambId, ambEmail, ambEmailHash, ambAliasHash],
  );
  const resolvedAmbId = (
    await pool.query(
      "SELECT customer_id FROM customer_accounts WHERE referral_code = 'HIVE-DEMO'",
    )
  ).rows[0]?.customer_id;
  if (resolvedAmbId) {
    await pool.query(
      `INSERT INTO reward_vouchers (voucher_id, code, customer_id, source, kind, max_value_minor, state)
       VALUES ($1, 'FREE-DEMO2026', $2, 'loyalty_500', 'free_bar', 1200, 'active')
       ON CONFLICT (code) DO NOTHING`,
      [randomUUID(), resolvedAmbId],
    );
  }
  await pool.query(
    `INSERT INTO sample_distributions (sample_id, sample_code, variant_key, location_key, quantity, unit_cogs_minor, recipient_alias, actor_key, operation_id)
     VALUES ($1, 'SMP-DEMO', 'the-true-soap-4oz-bar', $2, 1, 450, 'Local Tester Demo', 'local-preview', $3)
     ON CONFLICT (sample_code) DO NOTHING`,
    [randomUUID(), LOCATION_KEY, randomUUID()],
  );
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderLocalStripeCheckoutPage(
  session,
  defaultEmail = "buyer@example.com",
) {
  const money = (minor) => `$${(minor / 100).toFixed(2)}`;
  const itemsHtml = session.line_items.data
    .map(
      (item) =>
        `<li><span>${escapeHtml(item.price.product.name)} &times; ${item.quantity}</span><strong>${money(item.amount_subtotal)}</strong></li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Stripe Test Checkout Simulator | The True Hive</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f6f9fc; color: #0a2540; }
    main { max-width: 560px; margin: 2rem auto; padding: 1.5rem; background: #fff; border: 1px solid #e3e8ee; border-radius: 12px; box-shadow: 0 8px 24px rgba(10,37,64,0.06); }
    .banner { background: #fef3c7; color: #92400e; padding: 0.5rem 0.75rem; border-radius: 6px; font-size: 0.82rem; font-weight: 700; margin-bottom: 1rem; }
    h1 { margin: 0 0 0.25rem; font-size: 1.35rem; }
    .sub { margin: 0 0 1rem; color: #425466; font-size: 0.88rem; }
    ul { list-style: none; padding: 0; margin: 0 0 1rem; border-top: 1px solid #e3e8ee; }
    li { display: flex; justify-content: space-between; padding: 0.55rem 0; border-bottom: 1px solid #e3e8ee; font-size: 0.92rem; }
    .totals { display: grid; gap: 0.35rem; margin-bottom: 1.25rem; font-size: 0.92rem; }
    .totals div { display: flex; justify-content: space-between; }
    .totals .grand { font-size: 1.1rem; font-weight: 800; padding-top: 0.4rem; border-top: 1px solid #cbd5e1; }
    label { display: grid; gap: 0.3rem; margin-bottom: 0.85rem; font-size: 0.85rem; font-weight: 600; }
    input { padding: 0.6rem 0.75rem; border: 1px solid #cbd5e1; border-radius: 6px; font: inherit; }
    .actions { display: flex; flex-wrap: wrap; gap: 0.65rem; margin-top: 1rem; }
    button { min-height: 44px; padding: 0.65rem 1.1rem; border-radius: 6px; font: inherit; font-weight: 700; cursor: pointer; border: 0; }
    .pay { background: #635bff; color: #fff; flex: 1; }
    .expire { background: #fee2e2; color: #991b1b; }
    .cancel { background: #e2e8f0; color: #0f172a; text-decoration: none; display: inline-flex; align-items: center; padding: 0 1rem; border-radius: 6px; font-weight: 600; font-size: 0.9rem; }
    .status { margin-top: 0.85rem; font-size: 0.88rem; font-weight: 600; color: #991b1b; }
  </style>
</head>
<body>
  <main>
    <div class="banner">LOCAL STRIPE TEST SIMULATOR &middot; REAL SIGNED WEBHOOKS &middot; NO REAL CHARGES</div>
    <h1>The True Hive &mdash; Test Checkout</h1>
    <p class="sub">Session <code>${escapeHtml(session.id)}</code> &middot; Order <code>${escapeHtml(session.client_reference_id)}</code></p>
    <ul>${itemsHtml}</ul>
    <div class="totals">
      <div><span>Subtotal</span><span>${money(session.amount_subtotal)}</span></div>
      ${session.total_details.amount_discount > 0 ? `<div><span>Single-use Stripe Coupon</span><span>&minus;${money(session.total_details.amount_discount)}</span></div>` : ""}
      <div class="grand"><span>Total due</span><span>${money(session.amount_total)}</span></div>
    </div>
    <form method="post" action="/_local-stripe/pay/${encodeURIComponent(session.id)}" data-local-stripe-form>
      <label>Customer email (earns Hive Points &amp; settles referrals)
        <input name="email" type="email" value="${escapeHtml(defaultEmail)}" required />
      </label>
      <label>Stripe Test Card Number (use 4242 4242 4242 4242 to pay, 4000 0000 0000 0002 to decline)
        <input name="cardNumber" type="text" value="4242 4242 4242 4242" required />
      </label>
      <div class="actions">
        <button type="submit" name="action" value="pay" class="pay">Pay ${money(session.amount_total)} with Test Card</button>
        <button type="submit" name="action" value="expire" class="expire">Expire Hold</button>
        <a class="cancel" href="/checkout/cancel">Cancel</a>
      </div>
    </form>
  </main>
</body>
</html>`;
}

async function readNodeBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function dispatchSignedWebhook(type, dataObject) {
  const payload = JSON.stringify({
    id: `evt_local_${randomBytes(8).toString("hex")}`,
    object: "event",
    api_version: STRIPE_API_VERSION,
    livemode: false,
    type,
    data: { object: dataObject },
  });
  const signature = stripeSdk.webhooks.generateTestHeaderString({
    payload,
    secret: WEBHOOK_SECRET,
    timestamp: Math.floor(Date.now() / 1000),
  });
  const res = await fetch(`${ORIGIN}/api/webhooks/stripe`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "stripe-signature": signature,
    },
    body: payload,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

await setupDatabase();
const { handler: astroHandler } =
  await import("../../../dist-site/server/entry.mjs");

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url ?? "/", ORIGIN);
    const pathname = parsedUrl.pathname;

    // 1a. Local test/preview customer member login (exercises REAL POST /api/auth/member/login!)
    if (pathname === "/_local-preview/member-login" && req.method === "GET") {
      const email = (
        parsedUrl.searchParams.get("email") || "member.demo@example.com"
      )
        .trim()
        .toLowerCase();
      const name = (parsedUrl.searchParams.get("name") || "Casey").trim();
      const loginRes = await fetch(`${ORIGIN}/api/auth/member/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          Host: new URL(ORIGIN).host,
        },
        body: JSON.stringify({
          idToken: `local-member-token:${email}|${name}`,
          displayName: name,
        }),
      });
      const setCookie = loginRes.headers.get("set-cookie");
      if (!loginRes.ok || !setCookie) {
        const errText = await loginRes.text().catch(() => "");
        res.writeHead(loginRes.status || 500, { "Content-Type": "text/plain" });
        res.end(`Local member login failed: ${errText}`);
        return;
      }
      res.writeHead(302, {
        Location: "/rewards",
        "Set-Cookie": setCookie,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    // 1. Local test/preview admin login (strictly NODE_ENV=test on 127.0.0.1)
    if (pathname === "/_local-preview/login" && req.method === "GET") {
      const pool = new Pool({ connectionString: DB_URL, ssl: false, max: 1 });
      try {
        const cookieValue = `local-session-${randomBytes(16).toString("hex")}`;
        const sessionHash = createHash("sha256")
          .update(cookieValue)
          .digest("hex");
        const expiresAt = new Date(Date.now() + 7 * 86_400_000);
        await pool.query(
          `INSERT INTO admin_sessions (session_hash, uid, expires_at)
           VALUES ($1, $2, $3)`,
          [sessionHash, ADMIN_UID, expiresAt],
        );
        const nextPath =
          parsedUrl.searchParams.get("next") || "/inventory/products";
        const safeNext =
          nextPath.startsWith("/") && !nextPath.startsWith("//")
            ? nextPath
            : "/inventory/products";
        res.writeHead(302, {
          Location: safeNext,
          "Set-Cookie": `${ADMIN_SESSION_COOKIE}=${cookieValue}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`,
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      } finally {
        await pool.end();
      }
    }

    // 2. Local Stripe Test-Card Hosted Checkout Simulator
    if (pathname.startsWith("/_local-stripe/pay/")) {
      const sessionId = decodeURIComponent(
        pathname.slice("/_local-stripe/pay/".length),
      );
      const session = stripeStore.sessions.get(sessionId);
      if (!session) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Unknown test checkout session.");
        return;
      }
      if (req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(renderLocalStripeCheckoutPage(session));
        return;
      }
      if (req.method === "POST") {
        const raw = (await readNodeBody(req)).toString("utf8");
        const form = new URLSearchParams(raw);
        const action = form.get("action") ?? "pay";
        const email = (form.get("email") ?? "buyer@example.com").trim();
        const cardDigits = (form.get("cardNumber") ?? "").replace(/\D/g, "");
        if (action === "expire") {
          session.status = "expired";
          session.payment_status = "unpaid";
          await dispatchSignedWebhook("checkout.session.expired", session);
          res.writeHead(302, {
            Location: "/checkout/cancel",
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        if (cardDigits !== "4242424242424242") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            renderLocalStripeCheckoutPage(session, email).replace(
              "</form>",
              `<p class="status" role="alert">Your test card was declined. Use 4242 4242 4242 4242 to complete this test payment.</p></form>`,
            ),
          );
          return;
        }
        session.status = "complete";
        session.payment_status = "paid";
        session.customer_email = email;
        session.customer_details = { email };
        const webhook = await dispatchSignedWebhook(
          "checkout.session.completed",
          session,
        );
        if (webhook.status !== 200) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Webhook failed", webhook }));
          return;
        }
        res.writeHead(302, {
          Location: "/checkout/return",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }
    }

    // 3. Local Stripe Signed Refund Simulator (triggers real charge.refunded webhook!)
    if (
      pathname.startsWith("/_local-stripe/refund/") &&
      req.method === "POST"
    ) {
      const orderId = decodeURIComponent(
        pathname.slice("/_local-stripe/refund/".length),
      );
      const pool = new Pool({ connectionString: DB_URL, ssl: false, max: 1 });
      try {
        const order = (
          await pool.query(
            "SELECT order_key, payment_intent_id, total_minor FROM orders WHERE order_key = $1",
            [orderId],
          )
        ).rows[0];
        if (!order?.payment_intent_id) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Paid Stripe order not found." }));
          return;
        }
        const bodyText = (await readNodeBody(req)).toString("utf8");
        const parsed = bodyText ? JSON.parse(bodyText) : {};
        const amountRefunded =
          typeof parsed.amountRefunded === "number"
            ? parsed.amountRefunded
            : order.total_minor;
        const webhook = await dispatchSignedWebhook("charge.refunded", {
          id: `ch_local_${randomBytes(6).toString("hex")}`,
          object: "charge",
          livemode: false,
          currency: "usd",
          payment_intent: order.payment_intent_id,
          amount_refunded: amountRefunded,
          metadata: { app: "the-true-hive", orderId: order.order_key },
        });
        res.writeHead(webhook.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(webhook.body));
        return;
      } finally {
        await pool.end();
      }
    }

    // 4. Keep server & client https://checkout.stripe.com validation 100% real;
    // remap only the final post-validation browser redirect inside NODE_ENV=test loopback JS.
    if (
      req.method === "GET" &&
      pathname.startsWith("/_astro/") &&
      pathname.endsWith(".js") &&
      !/\.\.|\\/.test(pathname)
    ) {
      const assetPath = path.resolve(
        process.cwd(),
        "dist-site/client",
        pathname.slice(1),
      );
      const allowedRoot = path.resolve(
        process.cwd(),
        "dist-site/client/_astro",
      );
      if (assetPath.startsWith(`${allowedRoot}${path.sep}`)) {
        try {
          const rawJs = await readFile(assetPath, "utf8");
          if (rawJs.includes("checkout.stripe.com")) {
            const patchedJs = rawJs.replace(
              /([a-zA-Z_$][\w$]*)\.navigate\(([a-zA-Z_$][\w$]*)\.href\)/,
              '$1.navigate("/_local-stripe/pay/"+encodeURIComponent($2.pathname.split("/").pop()||""))',
            );
            const buf = Buffer.from(patchedJs, "utf8");
            res.writeHead(200, {
              "Content-Type": "text/javascript; charset=utf-8",
              "Content-Length": String(buf.byteLength),
              "Cache-Control": "no-store",
            });
            res.end(buf);
            return;
          }
        } catch {
          // Fall through to Astro static handler.
        }
      }
    }

    // 5. All other routes go straight to the real built Astro application!
    astroHandler(req, res);
  } catch (error) {
    console.error("Full-stack harness error:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Local harness error.");
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `[full-stack-harness] Ready on ${ORIGIN} (demo=${SEED_DEMO ? "seeded" : "clean"})`,
  );
});
