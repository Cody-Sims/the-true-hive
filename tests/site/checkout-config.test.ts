import test from "node:test";
import assert from "node:assert/strict";
import {
  getCheckoutPresentation,
  prepareCheckoutStartup,
  readCheckoutConfig,
} from "../../src/server/commerce/config.ts";
import { GET as ready } from "../../src/pages/api/health/ready.ts";
import { GET as live } from "../../src/pages/api/health/live.ts";
import type { APIContext } from "astro";

const configured: NodeJS.ProcessEnv = {
  CHECKOUT_MODE: "stripe-test",
  INVENTORY_ENABLED: "true",
  CATALOG_SOURCE: "database",
  DATABASE_URL: "postgresql://offline:offline@db.example/hive",
  ADMIN_DATABASE_URL: "postgresql://offline_writer:offline@db.example/hive",
  CHECKOUT_LOCATION_KEY: "pickup-main",
  SITE_URL: "https://shop.example",
  STRIPE_SECRET_KEY: "sk_test_offlineFixture",
  STRIPE_WEBHOOK_SECRET: "whsec_offlineFixture",
};

const configuredLive: NodeJS.ProcessEnv = {
  ...configured,
  CHECKOUT_MODE: "stripe-live",
  CHECKOUT_LOCATION_KEY: "madisonville-main",
  STRIPE_SECRET_KEY: "sk_live_offlineFixture",
};

test("checkout defaults off and exposes no provider configuration", () => {
  assert.deepEqual(readCheckoutConfig({}), { mode: "disabled" });
  assert.deepEqual(getCheckoutPresentation({}), {
    enabled: false,
    mode: "disabled",
    locationKey: null,
  });
  assert.doesNotThrow(() => prepareCheckoutStartup({}));
});

test("only explicitly configured database/test checkout is presented as enabled", () => {
  assert.deepEqual(getCheckoutPresentation(configured), {
    enabled: true,
    mode: "stripe-test",
    locationKey: "pickup-main",
  });
  assert.equal(readCheckoutConfig(configured).mode, "stripe-test");
  assert.doesNotThrow(() => prepareCheckoutStartup(configured));
  assert(!JSON.stringify(getCheckoutPresentation(configured)).includes("sk_"));
});

test("configured storefront stock and test checkout must use the same location", () => {
  assert.doesNotThrow(() =>
    prepareCheckoutStartup({
      ...configured,
      STOREFRONT_LOCATION_KEY: "pickup-main",
    }),
  );
  for (const location of ["pickup-other", "../invalid"]) {
    const environment = { ...configured, STOREFRONT_LOCATION_KEY: location };
    assert.throws(() => readCheckoutConfig(environment));
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
  assert.deepEqual(
    readCheckoutConfig({
      ...configured,
      CHECKOUT_MODE: "disabled",
      STOREFRONT_LOCATION_KEY: "pickup-other",
    }),
    { mode: "disabled" },
  );
});

test("restricted test keys support least privilege without enabling live or disabled checkout", () => {
  const restricted = {
    ...configured,
    STRIPE_SECRET_KEY: "rk_test_offlineFixture",
  };
  assert.deepEqual(getCheckoutPresentation(restricted), {
    enabled: true,
    mode: "stripe-test",
    locationKey: "pickup-main",
  });
  assert.doesNotThrow(() => prepareCheckoutStartup(restricted));
  assert(!JSON.stringify(getCheckoutPresentation(restricted)).includes("rk_"));
  assert.deepEqual(
    readCheckoutConfig({ ...restricted, CHECKOUT_MODE: "disabled" }),
    {
      mode: "disabled",
    },
  );
});

test("stripe-live accepts valid live secret and restricted keys without leaking credentials", () => {
  for (const secretKey of [
    "sk_live_offlineFixture",
    "rk_live_offlineFixture",
  ]) {
    const environment = {
      ...configuredLive,
      STRIPE_SECRET_KEY: secretKey,
      STOREFRONT_LOCATION_KEY: "madisonville-main",
    };
    assert.deepEqual(readCheckoutConfig(environment), {
      mode: "stripe-live",
      locationKey: "madisonville-main",
      siteOrigin: "https://shop.example",
      secretKey,
      webhookSecret: configuredLive["STRIPE_WEBHOOK_SECRET"],
      taxEnabled: false,
    });
    const presentation = getCheckoutPresentation(environment);
    assert.deepEqual(presentation, {
      enabled: true,
      mode: "stripe-live",
      locationKey: "madisonville-main",
    });
    assert.doesNotThrow(() => prepareCheckoutStartup(environment));
    const serialized = JSON.stringify(presentation);
    assert(!serialized.includes("sk_"));
    assert(!serialized.includes("rk_"));
    assert(!serialized.includes("whsec_"));
  }
  assert.deepEqual(
    getCheckoutPresentation({
      ...configuredLive,
      CHECKOUT_LOCATION_KEY: "contest-booth",
    }),
    {
      enabled: true,
      mode: "stripe-live",
      locationKey: "contest-booth",
    },
  );
});

test("stripe-live rejects synthetic location keys while stripe-test still permits them", () => {
  for (const locationKey of [
    "test",
    "test-stock",
    "pickup-test",
    "main-test-1",
    "sandbox",
    "test-sandbox",
    "pickup-sandbox",
    "demo",
    "demo-store",
    "staging",
    "pickup-staging",
    "fake",
    "fake-location",
  ]) {
    for (const storefrontLocationKey of [undefined, locationKey]) {
      const liveEnv: NodeJS.ProcessEnv = {
        ...configuredLive,
        CHECKOUT_LOCATION_KEY: locationKey,
        ...(storefrontLocationKey === undefined
          ? {}
          : { STOREFRONT_LOCATION_KEY: storefrontLocationKey }),
      };
      assert.throws(() => readCheckoutConfig(liveEnv));
      assert.throws(() => prepareCheckoutStartup(liveEnv));
      assert.deepEqual(getCheckoutPresentation(liveEnv), {
        enabled: false,
        mode: "disabled",
        locationKey: null,
      });
    }
    const testEnv: NodeJS.ProcessEnv = {
      ...configured,
      CHECKOUT_LOCATION_KEY: locationKey,
      STOREFRONT_LOCATION_KEY: locationKey,
    };
    assert.deepEqual(getCheckoutPresentation(testEnv), {
      enabled: true,
      mode: "stripe-test",
      locationKey,
    });
  }
  const mismatchedStorefront: NodeJS.ProcessEnv = {
    ...configuredLive,
    STOREFRONT_LOCATION_KEY: "test-stock",
  };
  assert.throws(() => readCheckoutConfig(mismatchedStorefront));
  assert.deepEqual(getCheckoutPresentation(mismatchedStorefront), {
    enabled: false,
    mode: "disabled",
    locationKey: null,
  });
});

test("stripe-live rejects cross-mode keys, invalid modes, and missing live guards without credential echoes", () => {
  for (const change of [
    { CHECKOUT_MODE: "" },
    { CHECKOUT_MODE: "stripe-sandbox" },
    { CHECKOUT_MODE: "live" },
    { CHECKOUT_MODE: "STRIPE-LIVE" },
    { STRIPE_SECRET_KEY: "sk_test_privateSentinel" },
    { STRIPE_SECRET_KEY: "rk_test_privateSentinel" },
    { STRIPE_SECRET_KEY: "sk_org_privateSentinel" },
    { STRIPE_SECRET_KEY: "sk_live_short" },
    { STRIPE_SECRET_KEY: "rk_live_short" },
    { STRIPE_SECRET_KEY: `rk_live_${"a".repeat(241)}` },
    { CATALOG_SOURCE: "showcase" },
    { INVENTORY_ENABLED: "false" },
    { MIGRATION_DATABASE_URL: configuredLive["ADMIN_DATABASE_URL"] },
    {
      ADMIN_DATABASE_URL:
        "postgresql://offline_writer:privateSentinel@other.example/hive",
    },
    { STRIPE_WEBHOOK_SECRET: "privateSentinel" },
    { SITE_URL: "http://shop.example" },
    { SITE_URL: "https://localhost" },
    { STOREFRONT_LOCATION_KEY: "other-location" },
  ]) {
    const environment = { ...configuredLive, ...change };
    assert.throws(
      () => prepareCheckoutStartup(environment),
      (error: unknown) => {
        assert(error instanceof Error);
        assert(!error.message.includes("privateSentinel"));
        assert(!error.message.includes("sk_test_"));
        assert(!error.message.includes("rk_test_"));
        assert(!error.message.includes("sk_live_"));
        return true;
      },
    );
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
});

test("checkout roles share one normalized database target without sharing credentials", () => {
  for (const [publicUrl, privateUrl] of [
    [
      "postgresql://reader:readOnly@DB.EXAMPLE:5432/true%5Fhive",
      "postgres://writer:privateWrite@db.example/true_hive",
    ],
    [
      "postgresql://reader:readOnly@ep-hive-test-pooler.us-east-2.aws.neon.tech/hive",
      "postgresql://writer:privateWrite@ep-hive-test.us-east-2.aws.neon.tech:5432/hive",
    ],
  ] as const) {
    const environment = {
      ...configured,
      DATABASE_URL: publicUrl,
      ADMIN_DATABASE_URL: privateUrl,
    };
    assert.doesNotThrow(() => prepareCheckoutStartup(environment));
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: true,
      mode: "stripe-test",
      locationKey: "pickup-main",
    });
  }
});

test("different database targets and schema overrides fail closed without URL disclosure", () => {
  for (const [publicUrl, privateUrl] of [
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@other.example/hive",
    ],
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@db.example/other_database",
    ],
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@db.example:5433/hive",
    ],
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@db.example/Hive",
    ],
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@db.example/hive?options=-csearch_path%3Dother",
    ],
    [
      "postgresql://reader:readOnly@db.example/hive",
      "postgresql://writer:privateWrite@db.example/hive#other_schema",
    ],
    [
      "postgresql://reader:readOnly@ep-hive-test-pooler.us-east-2.aws.neon.tech/hive",
      "postgresql://writer:privateWrite@ep-other-test.us-east-2.aws.neon.tech/hive",
    ],
    [
      "postgresql://reader:readOnly@ep-hive-test-pooler.us-east-2.aws.neon.tech/hive",
      "postgresql://writer:privateWrite@ep-hive-test.us-west-2.aws.neon.tech/hive",
    ],
    [
      "postgresql://reader:readOnly@ep-hive-test-pooler.example/hive",
      "postgresql://writer:privateWrite@ep-hive-test.example/hive",
    ],
    [
      "postgresql://reader:readOnly@ep-hive-test-pooler.aws.neon.tech.attacker.example/hive",
      "postgresql://writer:privateWrite@ep-hive-test.aws.neon.tech.attacker.example/hive",
    ],
  ] as const) {
    const environment = {
      ...configured,
      DATABASE_URL: publicUrl,
      ADMIN_DATABASE_URL: privateUrl,
    };
    assert.throws(
      () => readCheckoutConfig(environment),
      (error: unknown) => {
        assert(error instanceof Error);
        assert(!error.message.includes(publicUrl));
        assert(!error.message.includes(privateUrl));
        assert(!error.message.includes("privateWrite"));
        assert(!error.message.includes("other_database"));
        return true;
      },
    );
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
  assert.deepEqual(
    readCheckoutConfig({
      ...configured,
      CHECKOUT_MODE: "disabled",
      DATABASE_URL: "not-a-database",
      ADMIN_DATABASE_URL: "different-not-a-database",
    }),
    { mode: "disabled" },
  );
});

test("test checkout cannot skip the enabled inventory deployment startup gate", () => {
  for (const value of [undefined, "false", "yes"]) {
    const environment = { ...configured, INVENTORY_ENABLED: value };
    assert.throws(() => prepareCheckoutStartup(environment));
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
});

test("invalid checkout configuration fails closed without credential echoes", () => {
  for (const change of [
    { CHECKOUT_MODE: "stripe-live" },
    { CHECKOUT_MODE: "stripe-other" },
    { CATALOG_SOURCE: "showcase" },
    { DATABASE_URL: "" },
    { DATABASE_URL: "not-a-database-private-value" },
    {
      DATABASE_URL:
        "postgresql://offline:offline@db.example/hive?sslmode=no-verify",
    },
    { DATABASE_TLS: "disable" },
    { ADMIN_DATABASE_URL: "" },
    { ADMIN_DATABASE_URL: "https://privateSentinel.example/database" },
    {
      ADMIN_DATABASE_URL:
        "postgresql://offline:offline@db.example/hive?sslmode=disable",
    },
    { MIGRATION_DATABASE_URL: configured["ADMIN_DATABASE_URL"] },
    { CHECKOUT_LOCATION_KEY: "" },
    { CHECKOUT_LOCATION_KEY: "../private" },
    { STRIPE_SECRET_KEY: "sk_live_privateSentinel" },
    { STRIPE_SECRET_KEY: "rk_live_privateSentinel" },
    { STRIPE_SECRET_KEY: "sk_org_privateSentinel" },
    { STRIPE_SECRET_KEY: "rk_test_short" },
    { STRIPE_SECRET_KEY: `rk_test_${"a".repeat(241)}` },
    { STRIPE_WEBHOOK_SECRET: "" },
    { STRIPE_WEBHOOK_SECRET: "privateSentinel" },
    { SITE_URL: "" },
    { SITE_URL: "https://privateSentinel:password@shop.example" },
    { SITE_URL: "https://shop.example/redirect" },
    { SITE_URL: "https://shop.example?redirect=privateSentinel" },
    { SITE_URL: "http://shop.example" },
    { SITE_URL: "https://localhost" },
    { SITE_URL: "http://127.0.0.1:4321" },
    { SITE_URL: "https://192.168.1.2" },
  ]) {
    const environment = { ...configured, ...change };
    assert.throws(
      () => prepareCheckoutStartup(environment),
      (error: unknown) => {
        assert(error instanceof Error);
        assert(!error.message.includes("privateSentinel"));
        assert(!error.message.includes("password"));
        return true;
      },
    );
    assert.deepEqual(getCheckoutPresentation(environment), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
});

test("disabled mode remains an incident switch even with old private configuration", () => {
  assert.deepEqual(
    getCheckoutPresentation({ ...configured, CHECKOUT_MODE: "disabled" }),
    { enabled: false, mode: "disabled", locationKey: null },
  );
  assert.deepEqual(
    getCheckoutPresentation({ ...configuredLive, CHECKOUT_MODE: "disabled" }),
    { enabled: false, mode: "disabled", locationKey: null },
  );
  assert.deepEqual(
    readCheckoutConfig({
      ...configured,
      CHECKOUT_MODE: "disabled",
      STRIPE_TAX_ENABLED: "invalid-ignored-when-disabled",
    }),
    { mode: "disabled" },
  );
});

test("STRIPE_TAX_ENABLED defaults to false, enables only on exact true, and fails closed on invalid values", () => {
  const defaultTest = readCheckoutConfig(configured);
  assert.equal(defaultTest.mode, "stripe-test");
  assert.equal(defaultTest.taxEnabled, false);

  const explicitFalse = readCheckoutConfig({
    ...configured,
    STRIPE_TAX_ENABLED: "false",
  });
  assert.equal(explicitFalse.mode, "stripe-test");
  assert.equal(explicitFalse.taxEnabled, false);

  for (const base of [configured, configuredLive]) {
    const enabled = readCheckoutConfig({
      ...base,
      STRIPE_TAX_ENABLED: "true",
    });
    assert.notEqual(enabled.mode, "disabled");
    if (enabled.mode !== "disabled") {
      assert.equal(enabled.mode, base["CHECKOUT_MODE"]);
      assert.equal(enabled.taxEnabled, true);
    }
    assert.doesNotThrow(() =>
      prepareCheckoutStartup({ ...base, STRIPE_TAX_ENABLED: "true" }),
    );
  }

  for (const invalid of [
    "",
    "1",
    "0",
    "TRUE",
    "FALSE",
    "yes",
    "no",
    " true ",
    "auto",
  ]) {
    const env = { ...configured, STRIPE_TAX_ENABLED: invalid };
    assert.throws(() => readCheckoutConfig(env));
    assert.throws(() => prepareCheckoutStartup(env));
    assert.deepEqual(getCheckoutPresentation(env), {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    });
  }
});

test("showcase readiness remains database-free with checkout off, and liveness stays minimal", async () => {
  const changes: NodeJS.ProcessEnv = {
    CHECKOUT_MODE: "disabled",
    CATALOG_SOURCE: "showcase",
    SITE_INDEXABLE: "false",
    SITE_URL: "https://shop.example",
  };
  const previous = Object.fromEntries(
    Object.keys(changes).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, changes);
  try {
    const response = await ready({} as APIContext);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ready",
      catalogSource: "showcase",
      inventoryConnected: false,
      checkoutEnabled: false,
    });
    assert.deepEqual(await (await live({} as APIContext)).json(), {
      status: "ok",
    });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
