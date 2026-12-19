import { createHash, randomBytes } from "node:crypto";

export class ReferralInputError extends Error {
  readonly code = "INVALID_REFERRAL_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "ReferralInputError";
  }
}

export interface ReferralReferrerIdentity {
  customerId?: string | undefined;
  email?: string | undefined;
  emailHash?: string | undefined;
  aliasGuardHash?: string | undefined;
}

export interface ReferralEligibilityInput {
  referrer: ReferralReferrerIdentity;
  buyerEmail: string;
  buyerHash?: string | null | undefined;
  referrerBuyerHashes?:
    readonly string[] | ReadonlySet<string> | null | undefined;
  buyerPriorPaidOrders: number;
  orderSubtotalMinor: number;
  minQualifyingMinor: number;
  referrerMonthlyRewardsCount: number;
  maxMonthlyRewards: number;
}

export type ReferralRejectionReason =
  | "self_referral_email"
  | "self_referral_alias"
  | "self_referral_browser"
  | "not_first_order"
  | "below_minimum"
  | "monthly_cap_reached";

export type ReferralEligibilityResult =
  { eligible: true } | { eligible: false; reason: ReferralRejectionReason };

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const EMAIL_LOCAL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_TLD_PATTERN = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const REFERRAL_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,31}$/;
const CODE_PREFIX_PATTERN = /^[A-Z0-9]{2,12}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

// Unambiguous uppercase alphanumeric set excluding 0, O, 1, I, and L.
const READABLE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const MAX_UNBIASED_BYTE =
  Math.floor(256 / READABLE_ALPHABET.length) * READABLE_ALPHABET.length;

function nonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ReferralInputError(
      `${label} must be a non-negative whole number.`,
    );
  }
  return value;
}

function validateSha256Hex(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!SHA256_HEX_PATTERN.test(normalized)) {
    throw new ReferralInputError(
      `${label} must be a 64-character SHA-256 hex digest.`,
    );
  }
  return normalized;
}

export function normalizeCustomerEmail(raw: string): string {
  if (
    typeof raw !== "string" ||
    !raw.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(raw)
  ) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 320 || /\s/.test(normalized)) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf("@")) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);

  if (
    local.length < 1 ||
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !EMAIL_LOCAL_PATTERN.test(local)
  ) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  if (
    domain.length < 3 ||
    domain.length > 255 ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    !domain.includes(".")
  ) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  const labels = domain.split(".");
  for (const label of labels) {
    if (!DOMAIN_LABEL_PATTERN.test(label)) {
      throw new ReferralInputError("Enter a valid customer email address.");
    }
  }
  const tld = labels[labels.length - 1]!;
  if (!DOMAIN_TLD_PATTERN.test(tld)) {
    throw new ReferralInputError("Enter a valid customer email address.");
  }

  return normalized;
}

export function computeEmailHash(normalizedEmail: string): string {
  const email = normalizeCustomerEmail(normalizedEmail);
  return createHash("sha256")
    .update(`true-hive:customer-email:v1:${email}`)
    .digest("hex");
}

export function computeAliasGuardHash(normalizedEmail: string): string {
  const email = normalizeCustomerEmail(normalizedEmail);
  const atIndex = email.indexOf("@");
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  const plusIndex = local.indexOf("+");
  let baseLocal = plusIndex >= 0 ? local.slice(0, plusIndex) : local;
  let canonicalDomain = domain;

  if (domain === "gmail.com" || domain === "googlemail.com") {
    canonicalDomain = "gmail.com";
    baseLocal = baseLocal.replaceAll(".", "");
  }

  if (!baseLocal) {
    baseLocal = local;
  }

  return createHash("sha256")
    .update(`true-hive:customer-alias:v1:${baseLocal}@${canonicalDomain}`)
    .digest("hex");
}

export function validateReferralCode(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    throw new ReferralInputError("Enter a valid referral code.");
  }
  const code = value.trim().toUpperCase();
  if (!REFERRAL_CODE_PATTERN.test(code)) {
    throw new ReferralInputError(
      "Referral codes must be 4 to 32 uppercase letters, digits, or hyphens starting with a letter or digit.",
    );
  }
  return code;
}

export function generateReadableCode(
  prefix: string,
  randomBytesFn: (size: number) => Uint8Array = randomBytes,
  length = 4,
): string {
  if (
    typeof prefix !== "string" ||
    !prefix.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(prefix)
  ) {
    throw new ReferralInputError("Code prefix must be alphanumeric.");
  }
  const cleanPrefix = prefix.trim().toUpperCase();
  if (!CODE_PREFIX_PATTERN.test(cleanPrefix)) {
    throw new ReferralInputError(
      "Code prefix must be 2 to 12 uppercase letters or digits.",
    );
  }
  if (
    typeof length !== "number" ||
    !Number.isInteger(length) ||
    length < 4 ||
    length > 16 ||
    cleanPrefix.length + 1 + length > 32
  ) {
    throw new ReferralInputError(
      "Code suffix length must be between 4 and 16.",
    );
  }
  if (typeof randomBytesFn !== "function") {
    throw new ReferralInputError(
      "A random byte generator function is required.",
    );
  }

  const chars: string[] = [];
  for (let attempt = 0; attempt < 16 && chars.length < length; attempt++) {
    const needed = length - chars.length;
    const bytes = randomBytesFn(needed);
    if (!(bytes instanceof Uint8Array) || bytes.length < needed) {
      throw new ReferralInputError(
        "Random byte generator returned insufficient bytes.",
      );
    }
    for (let i = 0; i < bytes.length && chars.length < length; i++) {
      const byte = bytes[i]!;
      if (byte < MAX_UNBIASED_BYTE) {
        chars.push(READABLE_ALPHABET[byte % READABLE_ALPHABET.length]!);
      }
    }
  }

  if (chars.length < length) {
    const needed = length - chars.length;
    const bytes = randomBytesFn(needed);
    if (!(bytes instanceof Uint8Array) || bytes.length < needed) {
      throw new ReferralInputError(
        "Random byte generator returned insufficient bytes.",
      );
    }
    for (let i = 0; i < needed; i++) {
      chars.push(READABLE_ALPHABET[bytes[i]! % READABLE_ALPHABET.length]!);
    }
  }

  return `${cleanPrefix}-${chars.join("")}`;
}

export function evaluateReferralEligibility(
  input: ReferralEligibilityInput,
): ReferralEligibilityResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ReferralInputError("Referral eligibility input is required.");
  }
  if (
    !input.referrer ||
    typeof input.referrer !== "object" ||
    Array.isArray(input.referrer)
  ) {
    throw new ReferralInputError("Referrer identity is required.");
  }

  const buyerEmail = normalizeCustomerEmail(input.buyerEmail);
  const buyerEmailHash = computeEmailHash(buyerEmail);
  const buyerAliasGuardHash = computeAliasGuardHash(buyerEmail);

  const buyerPriorPaidOrders = nonNegativeInt(
    input.buyerPriorPaidOrders,
    "buyerPriorPaidOrders",
  );
  const orderSubtotalMinor = nonNegativeInt(
    input.orderSubtotalMinor,
    "orderSubtotalMinor",
  );
  const minQualifyingMinor = nonNegativeInt(
    input.minQualifyingMinor,
    "minQualifyingMinor",
  );
  const referrerMonthlyRewardsCount = nonNegativeInt(
    input.referrerMonthlyRewardsCount,
    "referrerMonthlyRewardsCount",
  );
  const maxMonthlyRewards = nonNegativeInt(
    input.maxMonthlyRewards,
    "maxMonthlyRewards",
  );

  let referrerEmailHash: string | null = null;
  let referrerAliasGuardHash: string | null = null;

  if (input.referrer.email !== undefined) {
    const normalizedReferrerEmail = normalizeCustomerEmail(
      input.referrer.email,
    );
    referrerEmailHash = computeEmailHash(normalizedReferrerEmail);
    referrerAliasGuardHash = computeAliasGuardHash(normalizedReferrerEmail);
  }
  if (input.referrer.emailHash !== undefined) {
    referrerEmailHash = validateSha256Hex(
      input.referrer.emailHash,
      "referrer.emailHash",
    );
  }
  if (input.referrer.aliasGuardHash !== undefined) {
    referrerAliasGuardHash = validateSha256Hex(
      input.referrer.aliasGuardHash,
      "referrer.aliasGuardHash",
    );
  }

  if (!referrerEmailHash && !referrerAliasGuardHash) {
    throw new ReferralInputError(
      "Referrer identity must include email or email/alias hashes.",
    );
  }

  if (referrerEmailHash && buyerEmailHash === referrerEmailHash) {
    return { eligible: false, reason: "self_referral_email" };
  }

  if (
    referrerAliasGuardHash &&
    buyerAliasGuardHash === referrerAliasGuardHash
  ) {
    return { eligible: false, reason: "self_referral_alias" };
  }

  if (typeof input.buyerHash === "string" && input.buyerHash.trim()) {
    const normalizedBuyerHash = input.buyerHash.trim();
    const hashes = input.referrerBuyerHashes;
    if (hashes instanceof Set) {
      if (hashes.has(normalizedBuyerHash)) {
        return { eligible: false, reason: "self_referral_browser" };
      }
    } else if (Array.isArray(hashes)) {
      if (
        hashes.some(
          (entry) =>
            typeof entry === "string" && entry.trim() === normalizedBuyerHash,
        )
      ) {
        return { eligible: false, reason: "self_referral_browser" };
      }
    }
  }

  if (buyerPriorPaidOrders > 0) {
    return { eligible: false, reason: "not_first_order" };
  }

  if (orderSubtotalMinor < minQualifyingMinor) {
    return { eligible: false, reason: "below_minimum" };
  }

  if (referrerMonthlyRewardsCount >= maxMonthlyRewards) {
    return { eligible: false, reason: "monthly_cap_reached" };
  }

  return { eligible: true };
}
