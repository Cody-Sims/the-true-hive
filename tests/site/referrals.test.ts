import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  ReferralInputError,
  computeAliasGuardHash,
  computeEmailHash,
  evaluateReferralEligibility,
  generateReadableCode,
  normalizeCustomerEmail,
  validateReferralCode,
  type ReferralEligibilityInput,
} from "../../src/domain/referrals.ts";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

test("normalizeCustomerEmail trims, lowercases, and rejects invalid or header-injection inputs", () => {
  assert.equal(
    normalizeCustomerEmail("  Alice.Smith+Soap@Example.COM  "),
    "alice.smith+soap@example.com",
  );
  assert.equal(
    normalizeCustomerEmail("user_1-test@sub.domain.co.uk"),
    "user_1-test@sub.domain.co.uk",
  );

  // Max length 320 boundary (64-char local + '@' + 255-char domain = 320)
  const maxLocal = "a".repeat(64);
  const domain255 = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(59)}.com`;
  const exact320 = `${maxLocal}@${domain255}`;
  assert.equal(exact320.length, 320);
  assert.equal(normalizeCustomerEmail(exact320), exact320);

  const over320 = `${maxLocal}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(60)}.com`;
  assert.equal(over320.length, 321);
  assert.throws(() => normalizeCustomerEmail(over320), ReferralInputError);

  for (const bad of [
    "",
    "   ",
    "plainaddress",
    "@example.com",
    "alice@",
    "alice@@example.com",
    "alice @example.com",
    "alice@exa mple.com",
    ".alice@example.com",
    "alice.@example.com",
    "al..ice@example.com",
    "alice@localhost",
    "alice@127.0.0.1",
    "alice@-example.com",
    "alice@example-.com",
    "alice@example.c",
    `${"a".repeat(65)}@example.com`,
    "alice@example.com\r\nBcc: attacker@evil.com",
    "alice@example.com\n",
    "alice\t@example.com",
    "alice\u0000@example.com",
    null,
    undefined,
    42,
  ]) {
    assert.throws(
      () => normalizeCustomerEmail(bad as string),
      ReferralInputError,
      String(bad),
    );
  }
});

test("computeEmailHash and computeAliasGuardHash match domain-separated SHA-256 and collapse Gmail/sub-address aliases", () => {
  assert.equal(
    computeEmailHash("ALICE@Example.COM"),
    sha256("true-hive:customer-email:v1:alice@example.com"),
  );
  assert.equal(computeEmailHash("alice@example.com").length, 64);

  const canonicalGmail = sha256("true-hive:customer-alias:v1:alice@gmail.com");
  for (const variant of [
    "alice@gmail.com",
    "a.l.i.c.e@gmail.com",
    "alice+1@gmail.com",
    "A.L.I.C.E+ref99@GMAIL.COM",
    "a.l.i.c.e+soap@googlemail.com",
  ]) {
    assert.equal(computeAliasGuardHash(variant), canonicalGmail, variant);
  }

  // Non-Gmail strips +tag but preserves dots in local-part
  assert.equal(
    computeAliasGuardHash("alice.smith+promo@example.com"),
    computeAliasGuardHash("alice.smith@example.com"),
  );
  assert.notEqual(
    computeAliasGuardHash("alice.smith@example.com"),
    computeAliasGuardHash("alicesmith@example.com"),
  );
  assert.notEqual(
    computeAliasGuardHash("alice@gmail.com"),
    computeAliasGuardHash("bob@gmail.com"),
  );
});

test("validateReferralCode enforces strict uppercase alphanumeric/hyphen code contract", () => {
  assert.equal(validateReferralCode("  hive-7k4m "), "HIVE-7K4M");
  assert.equal(validateReferralCode("ABCD"), "ABCD");
  assert.equal(validateReferralCode("H".repeat(32)), "H".repeat(32));

  for (const bad of [
    "",
    "ABC",
    "H".repeat(33),
    "-HIVE-7K4M",
    "HIVE_7K4M",
    "HIVE 7K4M",
    "HIVE-7K4M\r",
    null,
    1234,
  ]) {
    assert.throws(
      () => validateReferralCode(bad),
      ReferralInputError,
      String(bad),
    );
  }
});

test("generateReadableCode produces unambiguous CSPRNG codes without 0/O/1/I/L and avoids modulo bias", () => {
  // Deterministic injected RNG (verifies rejection of biased bytes >= 248)
  let calls = 0;
  const mockRng = (size: number): Uint8Array => {
    calls++;
    if (calls === 1) return Uint8Array.from([255, 0, 248, 1].slice(0, size));
    return Uint8Array.from([2, 3].slice(0, size));
  };
  const deterministic = generateReadableCode("hive", mockRng);
  assert.match(deterministic, /^HIVE-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/);
  assert.equal(calls, 2);
  assert.equal(validateReferralCode(deterministic), deterministic);

  // Real CSPRNG across prefixes
  for (const prefix of ["HIVE", "SMP", "FREE"]) {
    for (let i = 0; i < 60; i++) {
      const code = generateReadableCode(prefix);
      const suffix = code.slice(prefix.length + 1);
      assert.equal(code.startsWith(`${prefix}-`), true);
      assert.equal(suffix.length, 4);
      assert.doesNotMatch(suffix, /[0O1IL]/);
      assert.equal(validateReferralCode(code), code);
    }
  }

  for (const badPrefix of ["", "A", "BAD-PREFIX!", "TOOLONGPREFIX123"]) {
    assert.throws(
      () => generateReadableCode(badPrefix),
      ReferralInputError,
      badPrefix,
    );
  }
});

test("evaluateReferralEligibility blocks self-referrals, repeat orders, below-minimum orders, and capped ambassadors", () => {
  const base = (
    overrides: Partial<ReferralEligibilityInput> = {},
  ): ReferralEligibilityInput => ({
    referrer: { email: "alice@gmail.com" },
    buyerEmail: "friend@example.com",
    buyerHash: "browser-friend-1",
    referrerBuyerHashes: ["browser-alice-1", "browser-alice-2"],
    buyerPriorPaidOrders: 0,
    orderSubtotalMinor: 1500,
    minQualifyingMinor: 1500,
    referrerMonthlyRewardsCount: 9,
    maxMonthlyRewards: 10,
    ...overrides,
  });

  // Clean eligible referral
  assert.deepEqual(evaluateReferralEligibility(base()), { eligible: true });

  // $0 minimum qualifying spend (G-DEC-02 Option A)
  assert.deepEqual(
    evaluateReferralEligibility(
      base({ orderSubtotalMinor: 1000, minQualifyingMinor: 0 }),
    ),
    { eligible: true },
  );

  // Works when referrer is represented solely by stored DB hashes
  assert.deepEqual(
    evaluateReferralEligibility(
      base({
        referrer: {
          emailHash: computeEmailHash("alice@gmail.com"),
          aliasGuardHash: computeAliasGuardHash("alice@gmail.com"),
        },
        buyerEmail: "a.l.i.c.e+farm@gmail.com",
      }),
    ),
    { eligible: false, reason: "self_referral_alias" },
  );

  // Exact same email -> self_referral_email
  assert.deepEqual(
    evaluateReferralEligibility(base({ buyerEmail: "ALICE@gmail.com" })),
    { eligible: false, reason: "self_referral_email" },
  );

  // Gmail +tag, dot-variant, googlemail, and non-Gmail +tag -> self_referral_alias
  for (const aliasEmail of [
    "alice+1@gmail.com",
    "a.l.i.c.e@gmail.com",
    "a.l.i.c.e+test@googlemail.com",
  ]) {
    assert.deepEqual(
      evaluateReferralEligibility(base({ buyerEmail: aliasEmail })),
      { eligible: false, reason: "self_referral_alias" },
      aliasEmail,
    );
  }
  assert.deepEqual(
    evaluateReferralEligibility(
      base({
        referrer: { email: "bob@example.com" },
        buyerEmail: "bob+second@example.com",
      }),
    ),
    { eligible: false, reason: "self_referral_alias" },
  );

  // Same browser cookie hash (both Array and Set) -> self_referral_browser
  assert.deepEqual(
    evaluateReferralEligibility(base({ buyerHash: "browser-alice-2" })),
    { eligible: false, reason: "self_referral_browser" },
  );
  assert.deepEqual(
    evaluateReferralEligibility(
      base({
        buyerHash: "browser-alice-1",
        referrerBuyerHashes: new Set(["browser-alice-1"]),
      }),
    ),
    { eligible: false, reason: "self_referral_browser" },
  );

  // Prior paid order -> not_first_order
  assert.deepEqual(
    evaluateReferralEligibility(base({ buyerPriorPaidOrders: 1 })),
    { eligible: false, reason: "not_first_order" },
  );

  // Below minimum -> below_minimum
  assert.deepEqual(
    evaluateReferralEligibility(
      base({ orderSubtotalMinor: 1200, minQualifyingMinor: 1500 }),
    ),
    { eligible: false, reason: "below_minimum" },
  );

  // Monthly cap reached -> monthly_cap_reached
  assert.deepEqual(
    evaluateReferralEligibility(
      base({ referrerMonthlyRewardsCount: 10, maxMonthlyRewards: 10 }),
    ),
    { eligible: false, reason: "monthly_cap_reached" },
  );

  // Invalid numeric / identity inputs fail closed
  assert.throws(
    () => evaluateReferralEligibility(base({ buyerPriorPaidOrders: -1 })),
    ReferralInputError,
  );
  assert.throws(
    () => evaluateReferralEligibility(base({ referrer: {} })),
    ReferralInputError,
  );
});
