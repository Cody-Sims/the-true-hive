import { createHash } from "node:crypto";
import {
  createLookupLimiter,
  LOOKUP_LIMITS,
  LOOKUP_WINDOW_MS,
  type LookupAttempt,
  type LookupLimiter,
  type LookupLimits,
  type MemoryLookupLimiter,
} from "./lookup.ts";

const PRUNE_BATCH = 500;
const PRUNE_PROBABILITY = 0.01;
const WARNING_INTERVAL_MS = 600_000;

export interface LookupLimiterDatabase {
  query(
    text: string,
    values: unknown[],
  ): Promise<{ rows: { bucket: string; attempts: number }[] }>;
}

export interface DatabaseLookupLimiterOptions {
  now?: () => number;
  limits?: LookupLimits;
  /** Process-local limiter used for the address budget and as the degraded fallback. */
  fallback?: MemoryLookupLimiter;
  random?: () => number;
  warn?: (message: string) => void;
}

/** Domain-separated so a stored bucket can never be matched to an email hash, order reference or address elsewhere. */
function bucketDigest(purpose: string, value = "") {
  return createHash("sha256")
    .update(`true-hive:pickup-lookup-limit:v1:${purpose}:${value}`)
    .digest("hex");
}

const GLOBAL_BUCKET = bucketDigest("global");

// The global row is spent first and gates the email and reference rows in the same statement, so
// a flood past the global budget allocates no further rows and every statement takes its row locks
// in the same order (global, then the two sorted digests): no deadlocks between instances.
const CONSUME = `
  WITH spent_global AS (
    INSERT INTO pickup_lookup_attempts(bucket, window_start, attempts)
    VALUES ($1, $2::timestamptz, 1)
    ON CONFLICT (bucket, window_start)
    DO UPDATE SET attempts = pickup_lookup_attempts.attempts + 1
    RETURNING bucket, attempts
  ), spent_keys AS (
    INSERT INTO pickup_lookup_attempts(bucket, window_start, attempts)
    SELECT key, $2::timestamptz, 1 FROM unnest($3::text[]) AS key
    WHERE (SELECT attempts FROM spent_global) <= $4
    ON CONFLICT (bucket, window_start)
    DO UPDATE SET attempts = pickup_lookup_attempts.attempts + 1
    RETURNING bucket, attempts
  )
  SELECT bucket, attempts FROM spent_global
  UNION ALL
  SELECT bucket, attempts FROM spent_keys`;

const PRUNE = `
  DELETE FROM pickup_lookup_attempts WHERE (bucket, window_start) IN (
    SELECT bucket, window_start FROM pickup_lookup_attempts
    WHERE window_start < $1::timestamptz ORDER BY window_start LIMIT $2
  )`;

/**
 * Shared fixed-window limiter for the authoritative email, reference and global budgets, so they
 * hold across application instances. Windows are aligned to the clock, rows hold only digests, and
 * expired windows are pruned opportunistically (once per window per process and on ~1% of calls).
 * A bucket that is already over its limit stays limited (fail closed). If the table is missing, the
 * role lacks privilege or the database errors, the call degrades to the in-process limiter with one
 * rate-limited, PII-free warning: customers are neither blocked nor left unlimited. The coarse
 * address budget stays in process, checked first, so a flooding address never costs a database write.
 */
export function createDatabaseLookupLimiter(
  database: () => LookupLimiterDatabase,
  options: DatabaseLookupLimiterOptions = {},
): LookupLimiter {
  const now = options.now ?? Date.now;
  const limits = options.limits ?? LOOKUP_LIMITS;
  const fallback = options.fallback ?? createLookupLimiter(now, limits);
  const random = options.random ?? Math.random;
  const warn = options.warn ?? ((message) => console.warn(message));
  let prunedWindow = 0;
  let warnedAt = Number.NEGATIVE_INFINITY;

  function warnOnce(error: unknown) {
    const time = now();
    if (time - warnedAt < WARNING_INTERVAL_MS) return;
    warnedAt = time;
    const code = (error as { code?: unknown } | null)?.code;
    warn(
      `Order lookup shared rate limiter unavailable; using per-instance limits${
        typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
          ? ` (SQLSTATE ${code})`
          : ""
      }.`,
    );
  }

  async function consume(attempt: LookupAttempt, windowStart: number) {
    const emailBucket = bucketDigest("email", attempt.emailKey);
    const referenceBucket = bucketDigest("reference", attempt.referenceKey);
    const result = await database().query(CONSUME, [
      GLOBAL_BUCKET,
      new Date(windowStart),
      [emailBucket, referenceBucket].sort(),
      limits.global,
    ]);
    const attempts = new Map(
      result.rows.map((row) => [row.bucket, Number(row.attempts)]),
    );
    const spentGlobal = attempts.get(GLOBAL_BUCKET);
    if (spentGlobal === undefined) throw new Error("Missing limiter row.");
    if (spentGlobal > limits.global) return false;
    const email = attempts.get(emailBucket);
    const reference = attempts.get(referenceBucket);
    if (email === undefined || reference === undefined)
      throw new Error("Missing limiter row.");
    return email <= limits.email && reference <= limits.reference;
  }

  async function prune(windowStart: number) {
    if (prunedWindow === windowStart && random() >= PRUNE_PROBABILITY) return;
    prunedWindow = windowStart;
    try {
      await database().query(PRUNE, [new Date(windowStart), PRUNE_BATCH]);
    } catch {
      // Best effort: a failed prune only leaves expired rows for a later call.
    }
  }

  return {
    async allow(attempt) {
      if (!fallback.allowAddress(attempt.address)) return false;
      const windowStart =
        Math.floor(now() / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
      let allowed: boolean;
      try {
        allowed = await consume(attempt, windowStart);
      } catch (error) {
        warnOnce(error);
        return fallback.allowStrict(attempt);
      }
      await prune(windowStart);
      return allowed;
    },
  };
}
