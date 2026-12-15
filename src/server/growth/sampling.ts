import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { AdminError, adminError } from "../admin/errors.ts";
import {
  SamplingInputError,
  summarizeLongevityByGroup,
  validateSampleCode,
  validateSampleDistribution,
  validateSampleFeedback,
  type LongevityBucket,
  type LongevityRecord,
  type SampleDistributionInput,
  type SampleFeedbackInput,
  type WashMethod,
} from "../../domain/sampling.ts";
import {
  computeAliasGuardHash,
  computeEmailHash,
  generateReadableCode,
} from "../../domain/referrals.ts";

export class FeedbackBoundaryError extends Error {
  readonly status: 400 | 404 | 409 | 503;
  readonly code: string;

  constructor(status: 400 | 404 | 409 | 503, code: string, message: string) {
    super(message);
    this.name = "FeedbackBoundaryError";
    this.status = status;
    this.code = code;
  }
}

export interface SampleDistributionRecord {
  sampleId: string;
  sampleCode: string;
  variantKey: string;
  productKey: string;
  productTitle: string;
  scentLabel: string | null;
  variantLabel: string;
  locationKey: string;
  locationName?: string;
  batchId: string | null;
  batchCode: string | null;
  quantity: number;
  unitCogsMinor: number | null;
  recipientAlias: string | null;
  ambassadorCustomerId: string | null;
  actorId: string;
  operationId: string;
  createdAt: string;
  feedbackSubmitted: boolean;
  cardPrintUrl: string;
}

export interface SampleDistributionStockLevel {
  variantKey: string;
  locationKey: string;
  onHand: number;
  held: number;
  committed: number;
  unavailable: number;
  sellable: number;
  revision: number;
}

export interface RecordSampleDistributionResult {
  sample: SampleDistributionRecord;
  level: SampleDistributionStockLevel;
  replayed: boolean;
}

export interface PublicSampleMetadata {
  sampleCode: string;
  productKey: string;
  productTitle: string;
  scentLabel: string | null;
  variantKey: string;
  variantLabel: string;
  alreadySubmitted: boolean;
}

export interface SubmitSampleFeedbackResult {
  feedbackId: string;
  bonusPointsAwarded: number;
  pointsBalance: number | null;
  referralCode: string | null;
  referralUrl: string | null;
}

export interface SamplesWorkspaceFeedbackRow {
  feedbackId: string;
  sampleCode: string | null;
  productKey: string;
  productTitle: string;
  scentLabel: string | null;
  variantLabel: string | null;
  washMethod: string;
  storageMethod: string;
  daysLasted: number;
  washesLasted: number;
  comfortScore: number;
  latherScore: number;
  scentScore: number;
  overallScore: number;
  wouldBuy: string;
  notes: string | null;
  receivedFreeSample: boolean;
  publicQuoteConsent: boolean;
  cureAgeWeeks: number | null;
  createdAt: string;
}

export interface SamplesWorkspace {
  distributions: SampleDistributionRecord[];
  recentFeedback: SamplesWorkspaceFeedbackRow[];
  longevity: {
    byWashMethod: LongevityBucket[];
    byProduct: LongevityBucket[];
    byCureAge: LongevityBucket[];
    totalFeedback: number;
    totalSamplesDistributed: number;
    totalBarsDistributed: number;
    sampleResponseRate: number;
  };
  variants: {
    variantKey: string;
    productKey: string;
    productTitle: string;
    scentLabel: string | null;
    variantLabel: string;
    sku: string;
    levels: {
      locationKey: string;
      onHand: number;
      sellable: number;
      held: number;
      committed: number;
      unavailable: number;
    }[];
  }[];
  locations: { key: string; name: string }[];
  batches: {
    id: string;
    code: string;
    productKey: string;
    productTitle: string;
    locationKey: string;
    curingStatus: string;
    createdAt: string;
  }[];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_CODE_RETRIES = 12;

const DISTRIBUTION_ALLOWED_KEYS = [
  "operationId",
  "sampleCode",
  "variantKey",
  "locationKey",
  "batchId",
  "quantity",
  "unitCogsMinor",
  "recipientAlias",
  "ambassadorCustomerId",
] as const;

const FEEDBACK_ALLOWED_KEYS = [
  "sampleCode",
  "productKey",
  "variantKey",
  "washMethod",
  "storageMethod",
  "daysLasted",
  "washesLasted",
  "comfortScore",
  "latherScore",
  "scentScore",
  "overallScore",
  "wouldBuy",
  "notes",
  "receivedFreeSample",
  "publicQuoteConsent",
  "email",
] as const;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function buildCardPrintUrl(sampleCode: string): string {
  return `/inventory/growth/cards?template=tester&code=${encodeURIComponent(sampleCode)}`;
}

function sliceCodePoints(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function isoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function runTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  options: { readOnly?: boolean; mapAdminErrors?: boolean } = {},
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(
      options.readOnly
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        : "BEGIN",
    );
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    if (options.mapAdminErrors) throw adminError(error);
    throw error;
  } finally {
    client.release(discard);
  }
}

function asPlainObject(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  return input as Record<string, unknown>;
}

interface LockedLevelRow extends QueryResultRow {
  variant_key: string;
  location_key: string;
  on_hand: number;
  held: number;
  committed: number;
  unavailable: number;
  revision: number;
  product_key: string;
  sku: string;
  label: string;
  variant_active: boolean;
  product_title: string;
  scent_label: string | null;
  product_archived: boolean;
}

export async function recordSampleDistribution(
  pool: Pool,
  input: unknown,
  actorId: string,
  options?: { randomBytesFn?: (size: number) => Uint8Array },
): Promise<RecordSampleDistributionResult> {
  const raw = asPlainObject(input);
  if (!raw)
    throw new AdminError(400, "INVALID_INPUT", "A JSON object is required.");
  if (
    Object.keys(raw).some(
      (k) => !(DISTRIBUTION_ALLOWED_KEYS as readonly string[]).includes(k),
    )
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "The request contains unsupported fields.",
    );
  }
  const rawOpId = raw["operationId"];
  if (typeof rawOpId !== "string" || !UUID_PATTERN.test(rawOpId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A UUID operation ID is required.",
    );
  }
  const operationId = rawOpId.toLowerCase();
  if (typeof actorId !== "string" || !ACTOR_PATTERN.test(actorId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A trusted operator identity is required.",
    );
  }

  let validated: ReturnType<typeof validateSampleDistribution>;
  try {
    validated = validateSampleDistribution(
      raw as unknown as SampleDistributionInput,
    );
  } catch (error) {
    if (error instanceof SamplingInputError) {
      throw new AdminError(400, "INVALID_INPUT", error.message);
    }
    throw error;
  }

  const requestHash = createHash("sha256")
    .update(
      canonicalJson({
        action: "sample_distribute",
        actorId,
        input: validated,
      }),
    )
    .digest("hex");

  const rng = options?.randomBytesFn ?? randomBytes;

  return runTransaction(
    pool,
    async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [operationId],
      );

      const previous = (
        await client.query<{
          request_hash: string;
          result: {
            sample: SampleDistributionRecord;
            level: SampleDistributionStockLevel;
          };
        }>(
          "SELECT request_hash, result FROM admin_operations WHERE operation_id = $1",
          [operationId],
        )
      ).rows[0];
      if (previous) {
        if (previous.request_hash !== requestHash) {
          throw new AdminError(
            409,
            "OPERATION_CONFLICT",
            "This operation ID was already used for a different request.",
          );
        }
        return {
          sample: previous.result.sample,
          level: previous.result.level,
          replayed: true,
        };
      }

      const location = (
        await client.query<{
          location_key: string;
          name: string;
          active: boolean;
        }>(
          "SELECT location_key, name, active FROM inventory_locations WHERE location_key = $1 FOR SHARE",
          [validated.locationKey],
        )
      ).rows[0];
      if (!location || !location.active) {
        throw new AdminError(
          400,
          "INVALID_INPUT",
          "Choose an active storage location.",
        );
      }

      const levelRow = (
        await client.query<LockedLevelRow>(
          `SELECT l.variant_key, l.location_key, l.on_hand, l.held, l.committed, l.unavailable, l.revision,
                  v.product_key, v.sku, v.label, v.active AS variant_active,
                  p.title AS product_title, p.scent_label, p.archived AS product_archived
           FROM inventory_levels l
           JOIN product_variants v ON v.variant_key = l.variant_key
           JOIN products p ON p.product_key = v.product_key
           WHERE l.variant_key = $1 AND l.location_key = $2
           FOR UPDATE OF l`,
          [validated.variantKey, validated.locationKey],
        )
      ).rows[0];

      if (!levelRow) {
        throw new AdminError(
          404,
          "NOT_FOUND",
          "Variant stock balance was not found at this location.",
        );
      }
      if (!levelRow.variant_active || levelRow.product_archived) {
        throw new AdminError(
          409,
          "CONFLICT",
          "Choose an active, unarchived variant for sample distribution.",
        );
      }

      const beforeSellable =
        levelRow.on_hand -
        levelRow.held -
        levelRow.committed -
        levelRow.unavailable;
      if (beforeSellable < validated.quantity) {
        throw new AdminError(
          409,
          "INSUFFICIENT_STOCK",
          "Sample distribution cannot consume held, committed, or curing stock.",
          undefined,
          {
            variantKey: validated.variantKey,
            locationKey: validated.locationKey,
            requested: validated.quantity,
            sellable: beforeSellable,
            onHand: levelRow.on_hand,
            held: levelRow.held,
            committed: levelRow.committed,
            unavailable: levelRow.unavailable,
          },
        );
      }
      if (levelRow.revision >= 2147483647) {
        throw new AdminError(
          409,
          "REVISION_CONFLICT",
          "Stock revision reached its upper bound.",
        );
      }

      let batchCode: string | null = null;
      let resolvedUnitCogsMinor = validated.unitCogsMinor;

      if (validated.batchId) {
        const batchRow = (
          await client.query<{
            batch_id: string;
            batch_code: string;
            product_key: string;
            total_units: number;
          }>(
            `SELECT batch_id, batch_code, product_key, total_units
             FROM production_batches
             WHERE batch_id = $1
             FOR SHARE`,
            [validated.batchId],
          )
        ).rows[0];
        if (!batchRow) {
          throw new AdminError(
            404,
            "NOT_FOUND",
            "Production batch was not found.",
          );
        }
        if (batchRow.product_key !== levelRow.product_key) {
          throw new AdminError(
            400,
            "INVALID_INPUT",
            "Selected production batch does not match this variant's soap product.",
          );
        }
        batchCode = batchRow.batch_code;

        if (resolvedUnitCogsMinor === null && batchRow.total_units > 0) {
          const costRow = (
            await client.query<{ total_cost: string | number | null }>(
              `SELECT SUM(unit_cost_minor)::bigint AS total_cost
               FROM supply_movements
               WHERE batch_id = $1 AND unit_cost_minor IS NOT NULL`,
              [validated.batchId],
            )
          ).rows[0];
          const totalCost =
            costRow?.total_cost !== null && costRow?.total_cost !== undefined
              ? Number(costRow.total_cost)
              : 0;
          if (Number.isSafeInteger(totalCost) && totalCost > 0) {
            resolvedUnitCogsMinor = Math.round(
              totalCost / batchRow.total_units,
            );
          }
        }
      }

      if (validated.ambassadorCustomerId) {
        const ambassador = await client.query(
          "SELECT customer_id FROM customer_accounts WHERE customer_id = $1 FOR SHARE",
          [validated.ambassadorCustomerId],
        );
        if (!ambassador.rowCount) {
          throw new AdminError(
            404,
            "NOT_FOUND",
            "Ambassador customer account was not found.",
          );
        }
      }

      const afterOnHand = levelRow.on_hand - validated.quantity;
      const afterRevision = levelRow.revision + 1;
      await client.query(
        `UPDATE inventory_levels
         SET on_hand = $3, revision = $4
         WHERE variant_key = $1 AND location_key = $2`,
        [
          validated.variantKey,
          validated.locationKey,
          afterOnHand,
          afterRevision,
        ],
      );

      let sampleId: string | null = null;
      let sampleCode = "";
      let createdAt = "";
      const attempts = validated.sampleCode ? 1 : MAX_CODE_RETRIES;

      for (let attempt = 0; attempt < attempts; attempt++) {
        const candidateId = randomUUID();
        const candidateCode =
          validated.sampleCode ?? generateReadableCode("SMP", rng);
        const inserted = await client.query<{
          sample_id: string;
          created_at: Date | string;
        }>(
          `INSERT INTO sample_distributions (
             sample_id, sample_code, variant_key, location_key, batch_id,
             quantity, unit_cogs_minor, recipient_alias, ambassador_customer_id,
             actor_key, operation_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (sample_code) DO NOTHING
           RETURNING sample_id, created_at`,
          [
            candidateId,
            candidateCode,
            validated.variantKey,
            validated.locationKey,
            validated.batchId,
            validated.quantity,
            resolvedUnitCogsMinor,
            validated.recipientAlias,
            validated.ambassadorCustomerId,
            actorId,
            operationId,
          ],
        );
        if (inserted.rows[0]) {
          sampleId = inserted.rows[0].sample_id;
          sampleCode = candidateCode;
          createdAt = isoString(inserted.rows[0].created_at);
          break;
        }
        if (validated.sampleCode) {
          throw new AdminError(
            409,
            "DUPLICATE_SAMPLE_CODE",
            "That sample code is already in use.",
          );
        }
      }

      if (!sampleId) {
        throw new AdminError(
          503,
          "SAMPLE_CODE_EXHAUSTED",
          "Could not allocate a unique sample code. Please retry.",
        );
      }

      const reason = sliceCodePoints(
        `Gifted sample ${sampleCode}${validated.recipientAlias ? ` (${validated.recipientAlias})` : ""}${batchCode ? ` [batch ${batchCode}]` : ""}`,
        500,
      );

      // Single-source constraint on inventory_movements: set sample_id only (batch_id stays on sample_distributions).
      await client.query(
        `INSERT INTO inventory_movements (
           operation_id, variant_key, location_key, delta, actor_id, reason,
           before_on_hand, after_on_hand, before_revision, after_revision,
           movement_type, sample_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'gifted_sample',$11)`,
        [
          operationId,
          validated.variantKey,
          validated.locationKey,
          -validated.quantity,
          actorId,
          reason,
          levelRow.on_hand,
          afterOnHand,
          levelRow.revision,
          afterRevision,
          sampleId,
        ],
      );

      const sample: SampleDistributionRecord = {
        sampleId,
        sampleCode,
        variantKey: validated.variantKey,
        productKey: levelRow.product_key,
        productTitle: levelRow.product_title,
        scentLabel: levelRow.scent_label ?? null,
        variantLabel: levelRow.label,
        locationKey: validated.locationKey,
        locationName: location.name,
        batchId: validated.batchId,
        batchCode,
        quantity: validated.quantity,
        unitCogsMinor: resolvedUnitCogsMinor,
        recipientAlias: validated.recipientAlias,
        ambassadorCustomerId: validated.ambassadorCustomerId,
        actorId,
        operationId,
        createdAt,
        feedbackSubmitted: false,
        cardPrintUrl: buildCardPrintUrl(sampleCode),
      };

      const level: SampleDistributionStockLevel = {
        variantKey: validated.variantKey,
        locationKey: validated.locationKey,
        onHand: afterOnHand,
        held: levelRow.held,
        committed: levelRow.committed,
        unavailable: levelRow.unavailable,
        sellable:
          afterOnHand -
          levelRow.held -
          levelRow.committed -
          levelRow.unavailable,
        revision: afterRevision,
      };

      const beforeData = {
        variantKey: validated.variantKey,
        locationKey: validated.locationKey,
        onHand: levelRow.on_hand,
        revision: levelRow.revision,
      };
      const afterData = {
        variantKey: validated.variantKey,
        locationKey: validated.locationKey,
        onHand: afterOnHand,
        revision: afterRevision,
        sampleId,
        sampleCode,
      };
      const auditResult = { sample, level };

      await client.query(
        `INSERT INTO admin_operations (
           operation_id, actor_key, action, resource_key, request_hash,
           before_data, after_data, result
         ) VALUES ($1,$2,'sample_distribute',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
        [
          operationId,
          actorId,
          validated.variantKey,
          requestHash,
          JSON.stringify(beforeData),
          JSON.stringify(afterData),
          JSON.stringify(auditResult),
        ],
      );

      return { sample, level, replayed: false };
    },
    { mapAdminErrors: true },
  );
}

export async function lookupPublicSampleByCode(
  pool: Pool,
  sampleCode: string,
): Promise<PublicSampleMetadata | null> {
  const code = validateSampleCode(sampleCode);
  const result = await pool.query<{
    sampleCode: string;
    productKey: string;
    productTitle: string;
    scentLabel: string | null;
    variantKey: string;
    variantLabel: string;
    alreadySubmitted: boolean;
  }>(
    `SELECT
       sd.sample_code AS "sampleCode",
       p.product_key AS "productKey",
       p.title AS "productTitle",
       p.scent_label AS "scentLabel",
       v.variant_key AS "variantKey",
       v.label AS "variantLabel",
       EXISTS (
         SELECT 1 FROM sample_feedback sf WHERE sf.sample_id = sd.sample_id
       ) AS "alreadySubmitted"
     FROM sample_distributions sd
     JOIN product_variants v ON v.variant_key = sd.variant_key
     JOIN products p ON p.product_key = v.product_key
     WHERE sd.sample_code = $1`,
    [code],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    sampleCode: row.sampleCode,
    productKey: row.productKey,
    productTitle: row.productTitle,
    scentLabel: row.scentLabel ?? null,
    variantKey: row.variantKey,
    variantLabel: row.variantLabel,
    alreadySubmitted: Boolean(row.alreadySubmitted),
  };
}

export function validateFeedbackPayload(
  input: unknown,
): ReturnType<typeof validateSampleFeedback> {
  const raw = asPlainObject(input);
  if (!raw) {
    throw new FeedbackBoundaryError(
      400,
      "INVALID_SAMPLING_INPUT",
      "Sample feedback payload is required.",
    );
  }
  if (
    Object.keys(raw).some(
      (k) => !(FEEDBACK_ALLOWED_KEYS as readonly string[]).includes(k),
    )
  ) {
    throw new FeedbackBoundaryError(
      400,
      "INVALID_SAMPLING_INPUT",
      "The feedback submission contains unsupported fields.",
    );
  }
  try {
    return validateSampleFeedback(raw as unknown as SampleFeedbackInput);
  } catch (error) {
    if (error instanceof SamplingInputError) {
      throw new FeedbackBoundaryError(
        400,
        "INVALID_SAMPLING_INPUT",
        error.message,
      );
    }
    throw error;
  }
}

export async function submitSampleFeedback(
  pool: Pool,
  input: unknown,
  siteOrigin: string,
  options?: { randomBytesFn?: (size: number) => Uint8Array },
): Promise<SubmitSampleFeedbackResult> {
  const validated = validateFeedbackPayload(input);
  const rng = options?.randomBytesFn ?? randomBytes;
  const cleanOrigin = siteOrigin.replace(/\/$/, "");

  return runTransaction(pool, async (client) => {
    let sampleId: string | null = null;
    let productKey = validated.productKey;
    let variantKey = validated.variantKey;
    let receivedFreeSample = validated.receivedFreeSample;

    if (validated.sampleCode) {
      const sampleRow = (
        await client.query<{
          sample_id: string;
          variant_key: string;
          product_key: string;
        }>(
          `SELECT sd.sample_id, sd.variant_key, v.product_key
           FROM sample_distributions sd
           JOIN product_variants v ON v.variant_key = sd.variant_key
           WHERE sd.sample_code = $1`,
          [validated.sampleCode],
        )
      ).rows[0];
      if (!sampleRow) {
        throw new FeedbackBoundaryError(
          404,
          "SAMPLE_NOT_FOUND",
          "We could not find that sample code. Check your card or select your soap manually.",
        );
      }
      sampleId = sampleRow.sample_id;
      productKey = sampleRow.product_key;
      variantKey = sampleRow.variant_key;
      // FTC 16 CFR Part 255: verified gifted sample cards always record received_free_sample = true.
      receivedFreeSample = true;
    } else {
      const productRow = (
        await client.query<{ product_key: string }>(
          `SELECT product_key FROM products
           WHERE product_key = $1 AND published AND NOT archived AND kind IN ('active', 'concept')`,
          [productKey],
        )
      ).rows[0];
      if (!productRow) {
        throw new FeedbackBoundaryError(
          400,
          "UNKNOWN_PRODUCT",
          "Choose an active soap product.",
        );
      }
      if (variantKey) {
        const variantRow = (
          await client.query<{ variant_key: string }>(
            `SELECT variant_key FROM product_variants
             WHERE variant_key = $1 AND product_key = $2 AND active`,
            [variantKey, productKey],
          )
        ).rows[0];
        if (!variantRow) {
          throw new FeedbackBoundaryError(
            400,
            "UNKNOWN_VARIANT",
            "Choose an active soap format.",
          );
        }
      }
    }

    let customer: {
      customer_id: string;
      referral_code: string;
      points_balance: number;
    } | null = null;

    let createdNewCustomer = false;
    // Only link or create a customer_accounts record when a verified single-use
    // physical sample code was scanned — preventing unauthenticated email enumeration
    // or account pollution from direct /feedback submissions.
    if (sampleId && validated.email) {
      const emailHash = computeEmailHash(validated.email);
      const aliasGuardHash = computeAliasGuardHash(validated.email);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`customer-email:${emailHash}`],
      );

      const existing = (
        await client.query<{
          customer_id: string;
          referral_code: string;
          points_balance: number;
        }>(
          `SELECT customer_id, referral_code, points_balance
           FROM customer_accounts
           WHERE email_hash = $1
           FOR UPDATE`,
          [emailHash],
        )
      ).rows[0];

      if (existing) {
        customer = existing;
      } else {
        for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
          const candidateCustomerId = randomUUID();
          const referralCode = generateReadableCode("HIVE", rng);
          const insertedCustomer = await client.query<{
            customer_id: string;
            referral_code: string;
            points_balance: number;
          }>(
            `INSERT INTO customer_accounts (
               customer_id, email_normalized, email_hash, alias_guard_hash,
               referral_code
             ) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING
             RETURNING customer_id, referral_code, points_balance`,
            [
              candidateCustomerId,
              validated.email,
              emailHash,
              aliasGuardHash,
              referralCode,
            ],
          );
          if (insertedCustomer.rows[0]) {
            customer = insertedCustomer.rows[0];
            createdNewCustomer = true;
            break;
          }
          const raced = (
            await client.query<{
              customer_id: string;
              referral_code: string;
              points_balance: number;
            }>(
              `SELECT customer_id, referral_code, points_balance
               FROM customer_accounts
               WHERE email_hash = $1
               FOR UPDATE`,
              [emailHash],
            )
          ).rows[0];
          if (raced) {
            customer = raced;
            break;
          }
        }
        if (!customer) {
          throw new FeedbackBoundaryError(
            503,
            "FEEDBACK_UNAVAILABLE",
            "Could not prepare your Hive Rewards account right now. Please try again.",
          );
        }
      }
    }

    const feedbackId = randomUUID();
    try {
      await client.query(
        `INSERT INTO sample_feedback (
           feedback_id, sample_id, product_key, variant_key,
           wash_method, days_lasted, washes_lasted, storage_method,
           comfort_score, lather_score, scent_score, overall_score,
           would_buy, notes, received_free_sample, public_quote_consent,
           submitter_customer_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          feedbackId,
          sampleId,
          productKey,
          variantKey,
          validated.washMethod,
          validated.daysLasted,
          validated.washesLasted,
          validated.storageMethod,
          validated.comfortScore,
          validated.latherScore,
          validated.scentScore,
          validated.overallScore,
          validated.wouldBuy,
          validated.notes,
          receivedFreeSample,
          validated.publicQuoteConsent,
          customer?.customer_id ?? null,
        ],
      );
    } catch (error) {
      const dbError =
        error && typeof error === "object"
          ? (error as { code?: unknown; constraint?: unknown })
          : {};
      if (
        dbError.code === "23505" &&
        dbError.constraint === "sample_feedback_sample_unique"
      ) {
        throw new FeedbackBoundaryError(
          409,
          "DUPLICATE_SAMPLE_FEEDBACK",
          "Feedback for this sample bar has already been submitted. Thank you for testing!",
        );
      }
      throw error;
    }

    let bonusPointsAwarded = 0;
    // Never disclose an existing customer's cumulative Hive Points balance or referral
    // code to an unauthenticated email string; return only newly minted tester details.
    let pointsBalance: number | null = createdNewCustomer ? 0 : null;

    // Zero review-gating (FTC 16 CFR Part 255): every verified sample bar earns identical endowed progress
    // whenever loyalty is enabled in growth_settings.
    if (sampleId && customer) {
      const settingsRow = (
        await client.query<{
          loyalty_enabled: boolean;
          feedback_bonus_points: number;
        }>(
          "SELECT loyalty_enabled, feedback_bonus_points FROM growth_settings WHERE id = 1",
        )
      ).rows[0];
      const configuredBonus =
        settingsRow?.loyalty_enabled === true
          ? settingsRow.feedback_bonus_points
          : 0;

      if (configuredBonus > 0) {
        const updatedCustomer = (
          await client.query<{ points_balance: number }>(
            `UPDATE customer_accounts
             SET points_balance = points_balance + $2,
                 revision = revision + 1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE customer_id = $1
             RETURNING points_balance`,
            [customer.customer_id, configuredBonus],
          )
        ).rows[0]!;
        const nextBalance = updatedCustomer.points_balance;

        await client.query(
          `INSERT INTO loyalty_ledger (
             entry_id, customer_id, points_delta, balance_after,
             entry_type, feedback_id, operation_id, reason
           ) VALUES ($1, $2, $3, $4, 'feedback_bonus', $5, $6, $7)`,
          [
            randomUUID(),
            customer.customer_id,
            configuredBonus,
            nextBalance,
            feedbackId,
            randomUUID(),
            `Tester feedback bonus for sample ${validated.sampleCode}`,
          ],
        );

        bonusPointsAwarded = configuredBonus;
        if (createdNewCustomer) {
          pointsBalance = nextBalance;
        }
      }
    }

    return {
      feedbackId,
      bonusPointsAwarded,
      pointsBalance,
      referralCode: createdNewCustomer
        ? (customer?.referral_code ?? null)
        : null,
      referralUrl:
        createdNewCustomer && customer
          ? `${cleanOrigin}/r/${customer.referral_code}`
          : null,
    };
  });
}

function computeCureAgeWeeks(
  batchCreatedAt: Date | string | null | undefined,
  sampleCreatedAt: Date | string | null | undefined,
): number | null {
  if (!batchCreatedAt || !sampleCreatedAt) return null;
  const batchMs = new Date(batchCreatedAt).getTime();
  const sampleMs = new Date(sampleCreatedAt).getTime();
  if (!Number.isFinite(batchMs) || !Number.isFinite(sampleMs)) return null;
  const weeks = Math.max(0, (sampleMs - batchMs) / (7 * 86_400_000));
  return Math.round(weeks * 10) / 10;
}

export async function getSamplesWorkspace(
  pool: Pool,
  options: { limit?: number; offset?: number } = {},
): Promise<SamplesWorkspace> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const offset = Math.max(0, Math.min(1_000_000, options.offset ?? 0));

  return runTransaction(
    pool,
    async (client) => {
      const locations = (
        await client.query<{ key: string; name: string }>(
          `SELECT location_key AS key, name
           FROM inventory_locations
           WHERE active
           ORDER BY name, location_key`,
        )
      ).rows;

      const variantRows = (
        await client.query<{
          variantKey: string;
          productKey: string;
          productTitle: string;
          scentLabel: string | null;
          variantLabel: string;
          sku: string;
          locationKey: string | null;
          onHand: number | null;
          held: number | null;
          committed: number | null;
          unavailable: number | null;
        }>(
          `SELECT
             v.variant_key AS "variantKey",
             v.product_key AS "productKey",
             p.title AS "productTitle",
             p.scent_label AS "scentLabel",
             v.label AS "variantLabel",
             v.sku,
             l.location_key AS "locationKey",
             l.on_hand AS "onHand",
             l.held,
             l.committed,
             l.unavailable
           FROM product_variants v
           JOIN products p ON p.product_key = v.product_key
           LEFT JOIN inventory_levels l ON l.variant_key = v.variant_key
           LEFT JOIN inventory_locations loc ON loc.location_key = l.location_key AND loc.active
           WHERE NOT p.archived AND v.active
           ORDER BY p.display_order, p.product_key, v.display_order, v.variant_key, l.location_key`,
        )
      ).rows;

      const variantMap = new Map<
        string,
        SamplesWorkspace["variants"][number]
      >();
      const activeLocationKeys = new Set(locations.map((loc) => loc.key));
      for (const row of variantRows) {
        let entry = variantMap.get(row.variantKey);
        if (!entry) {
          entry = {
            variantKey: row.variantKey,
            productKey: row.productKey,
            productTitle: row.productTitle,
            scentLabel: row.scentLabel ?? null,
            variantLabel: row.variantLabel,
            sku: row.sku,
            levels: [],
          };
          variantMap.set(row.variantKey, entry);
        }
        if (
          row.locationKey &&
          activeLocationKeys.has(row.locationKey) &&
          row.onHand !== null
        ) {
          const held = row.held ?? 0;
          const committed = row.committed ?? 0;
          const unavailable = row.unavailable ?? 0;
          entry.levels.push({
            locationKey: row.locationKey,
            onHand: row.onHand,
            held,
            committed,
            unavailable,
            sellable: row.onHand - held - committed - unavailable,
          });
        }
      }

      const batches = (
        await client.query<{
          id: string;
          code: string;
          productKey: string;
          productTitle: string;
          locationKey: string;
          curingStatus: string;
          createdAt: Date | string;
        }>(
          `SELECT
             b.batch_id AS id,
             b.batch_code AS code,
             b.product_key AS "productKey",
             p.title AS "productTitle",
             b.location_key AS "locationKey",
             b.curing_status AS "curingStatus",
             b.created_at AS "createdAt"
           FROM production_batches b
           JOIN products p ON p.product_key = b.product_key
           ORDER BY b.created_at DESC, b.batch_id DESC
           LIMIT 50`,
        )
      ).rows.map((row) => ({
        ...row,
        createdAt: isoString(row.createdAt),
      }));

      const statsRow = (
        await client.query<{
          totalSamplesDistributed: number;
          totalBarsDistributed: number;
          respondedSamples: number;
        }>(
          `SELECT
             COUNT(*)::int AS "totalSamplesDistributed",
             COALESCE(SUM(sd.quantity), 0)::int AS "totalBarsDistributed",
             COUNT(sf.feedback_id)::int AS "respondedSamples"
           FROM sample_distributions sd
           LEFT JOIN sample_feedback sf ON sf.sample_id = sd.sample_id`,
        )
      ).rows[0] ?? {
        totalSamplesDistributed: 0,
        totalBarsDistributed: 0,
        respondedSamples: 0,
      };

      const distributionRows = (
        await client.query<{
          sampleId: string;
          sampleCode: string;
          variantKey: string;
          productKey: string;
          productTitle: string;
          scentLabel: string | null;
          variantLabel: string;
          locationKey: string;
          locationName: string;
          batchId: string | null;
          batchCode: string | null;
          quantity: number;
          unitCogsMinor: number | null;
          recipientAlias: string | null;
          ambassadorCustomerId: string | null;
          actorId: string;
          operationId: string;
          createdAt: Date | string;
          feedbackSubmitted: boolean;
        }>(
          `SELECT
             sd.sample_id AS "sampleId",
             sd.sample_code AS "sampleCode",
             sd.variant_key AS "variantKey",
             p.product_key AS "productKey",
             p.title AS "productTitle",
             p.scent_label AS "scentLabel",
             v.label AS "variantLabel",
             sd.location_key AS "locationKey",
             loc.name AS "locationName",
             sd.batch_id AS "batchId",
             b.batch_code AS "batchCode",
             sd.quantity,
             sd.unit_cogs_minor AS "unitCogsMinor",
             sd.recipient_alias AS "recipientAlias",
             sd.ambassador_customer_id AS "ambassadorCustomerId",
             sd.actor_key AS "actorId",
             sd.operation_id AS "operationId",
             sd.created_at AS "createdAt",
             (sf.feedback_id IS NOT NULL) AS "feedbackSubmitted"
           FROM sample_distributions sd
           JOIN product_variants v ON v.variant_key = sd.variant_key
           JOIN products p ON p.product_key = v.product_key
           JOIN inventory_locations loc ON loc.location_key = sd.location_key
           LEFT JOIN production_batches b ON b.batch_id = sd.batch_id
           LEFT JOIN sample_feedback sf ON sf.sample_id = sd.sample_id
           ORDER BY sd.created_at DESC, sd.sample_id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        )
      ).rows;

      const distributions: SampleDistributionRecord[] = distributionRows.map(
        (row) => ({
          ...row,
          scentLabel: row.scentLabel ?? null,
          createdAt: isoString(row.createdAt),
          feedbackSubmitted: Boolean(row.feedbackSubmitted),
          cardPrintUrl: buildCardPrintUrl(row.sampleCode),
        }),
      );

      const feedbackRows = (
        await client.query<{
          feedbackId: string;
          sampleCode: string | null;
          productKey: string;
          productTitle: string;
          scentLabel: string | null;
          lineKey: string | null;
          variantLabel: string | null;
          washMethod: WashMethod;
          storageMethod: string;
          daysLasted: number;
          washesLasted: number;
          comfortScore: number;
          latherScore: number;
          scentScore: number;
          overallScore: number;
          wouldBuy: string;
          notes: string | null;
          receivedFreeSample: boolean;
          publicQuoteConsent: boolean;
          batchCreatedAt: Date | string | null;
          sampleCreatedAt: Date | string | null;
          createdAt: Date | string;
        }>(
          `SELECT
             sf.feedback_id AS "feedbackId",
             sd.sample_code AS "sampleCode",
             sf.product_key AS "productKey",
             p.title AS "productTitle",
             p.scent_label AS "scentLabel",
             p.line_key AS "lineKey",
             v.label AS "variantLabel",
             sf.wash_method AS "washMethod",
             sf.storage_method AS "storageMethod",
             sf.days_lasted AS "daysLasted",
             sf.washes_lasted AS "washesLasted",
             sf.comfort_score AS "comfortScore",
             sf.lather_score AS "latherScore",
             sf.scent_score AS "scentScore",
             sf.overall_score AS "overallScore",
             sf.would_buy AS "wouldBuy",
             sf.notes,
             sf.received_free_sample AS "receivedFreeSample",
             sf.public_quote_consent AS "publicQuoteConsent",
             b.created_at AS "batchCreatedAt",
             sd.created_at AS "sampleCreatedAt",
             sf.created_at AS "createdAt"
           FROM sample_feedback sf
           JOIN products p ON p.product_key = sf.product_key
           LEFT JOIN product_variants v ON v.variant_key = sf.variant_key
           LEFT JOIN sample_distributions sd ON sd.sample_id = sf.sample_id
           LEFT JOIN production_batches b ON b.batch_id = sd.batch_id
           ORDER BY sf.created_at DESC, sf.feedback_id DESC
           LIMIT 2000`,
        )
      ).rows;

      const longevityRecords: LongevityRecord[] = [];
      const recentFeedback: SamplesWorkspaceFeedbackRow[] = [];

      for (let i = 0; i < feedbackRows.length; i++) {
        const row = feedbackRows[i]!;
        const cureAgeWeeks = computeCureAgeWeeks(
          row.batchCreatedAt,
          row.sampleCreatedAt,
        );
        const productLabel = row.scentLabel
          ? `${row.productTitle} — ${row.scentLabel}`
          : row.productTitle;
        longevityRecords.push({
          washMethod: row.washMethod,
          soapLine: row.lineKey ?? row.productKey,
          scent: productLabel,
          cureAgeWeeks,
          daysLasted: row.daysLasted,
          washesLasted: row.washesLasted,
          comfortScore: row.comfortScore,
          latherScore: row.latherScore,
          scentScore: row.scentScore,
          overallScore: row.overallScore,
        });
        if (i < 50) {
          recentFeedback.push({
            feedbackId: row.feedbackId,
            sampleCode: row.sampleCode ?? null,
            productKey: row.productKey,
            productTitle: row.productTitle,
            scentLabel: row.scentLabel ?? null,
            variantLabel: row.variantLabel ?? null,
            washMethod: row.washMethod,
            storageMethod: row.storageMethod,
            daysLasted: row.daysLasted,
            washesLasted: row.washesLasted,
            comfortScore: row.comfortScore,
            latherScore: row.latherScore,
            scentScore: row.scentScore,
            overallScore: row.overallScore,
            wouldBuy: row.wouldBuy,
            notes: row.notes ?? null,
            receivedFreeSample: Boolean(row.receivedFreeSample),
            publicQuoteConsent: Boolean(row.publicQuoteConsent),
            cureAgeWeeks,
            createdAt: isoString(row.createdAt),
          });
        }
      }

      const sampleResponseRate =
        statsRow.totalSamplesDistributed > 0
          ? Math.round(
              (statsRow.respondedSamples / statsRow.totalSamplesDistributed) *
                100,
            )
          : 0;

      return {
        distributions,
        recentFeedback,
        longevity: {
          byWashMethod: summarizeLongevityByGroup(
            longevityRecords,
            "wash_method",
          ),
          byProduct: summarizeLongevityByGroup(longevityRecords, "scent"),
          byCureAge: summarizeLongevityByGroup(
            longevityRecords,
            "cure_age_weeks",
          ),
          totalFeedback: feedbackRows.length,
          totalSamplesDistributed: statsRow.totalSamplesDistributed,
          totalBarsDistributed: statsRow.totalBarsDistributed,
          sampleResponseRate,
        },
        variants: [...variantMap.values()],
        locations,
        batches,
      };
    },
    { readOnly: true, mapAdminErrors: true },
  );
}
