import type { Pool } from "pg";
import { ConfigurationError } from "../config.ts";

export const CHECKOUT_RECONCILE_LOCK_KEY = "true-hive:checkout-reconcile";
export const DEFAULT_RECONCILE_BATCH_LIMIT = 25;

const INTERVAL_ERROR_MESSAGE =
  "CHECKOUT_RECONCILE_INTERVAL_SECONDS must be 0 or an integer from 60 to 3600.";

const ADVISORY_LOCK_SQL =
  "SELECT pg_try_advisory_lock(hashtextextended('true-hive:checkout-reconcile', 0)) AS locked";
const ADVISORY_UNLOCK_SQL =
  "SELECT pg_advisory_unlock(hashtextextended('true-hive:checkout-reconcile', 0)) AS unlocked";

export interface ReconcileSummary {
  checked: number;
  settled: number;
  pending: number;
  quarantined: number;
  failed: number;
}

export type ReconcileTickOutcome =
  | { status: "completed"; summary: ReconcileSummary }
  | { status: "locked" }
  | { status: "skipped_overlap" }
  | { status: "idle" }
  | { status: "error" };

export interface ReconcileSchedulerOptions {
  intervalSeconds: number;
  pool: Pick<Pool, "connect">;
  reconcile: () => Promise<ReconcileSummary>;
  hasPendingWork?: (() => Promise<boolean>) | undefined;
  onError?: ((error: unknown) => void) | undefined;
  idleBackoffMs?: number | undefined;
  now?: (() => number) | undefined;
}

export interface ReconcileScheduler {
  runOnce(): Promise<ReconcileTickOutcome>;
  stop(): void;
}

const ACTIVITY_VERSION_SYMBOL = Symbol.for(
  "true-hive:checkout-activity-version",
);

function getActivityVersion(): number {
  const store = globalThis as Record<symbol, unknown>;
  const current = store[ACTIVITY_VERSION_SYMBOL];
  return typeof current === "number" && Number.isSafeInteger(current)
    ? current
    : 0;
}

export function markCheckoutActivity(): void {
  const store = globalThis as Record<symbol, unknown>;
  store[ACTIVITY_VERSION_SYMBOL] = getActivityVersion() + 1;
}

export function readReconcileIntervalSeconds(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const raw = environment["CHECKOUT_RECONCILE_INTERVAL_SECONDS"];
  if (raw === undefined || raw === "" || raw === "0") return 0;
  if (/^[1-9][0-9]{1,3}$/.test(raw)) {
    const seconds = Number(raw);
    if (seconds >= 60 && seconds <= 3600) return seconds;
  }
  throw new ConfigurationError(INTERVAL_ERROR_MESSAGE);
}

export async function hasPendingCheckoutWork(
  pool: Pick<Pool, "query">,
): Promise<boolean> {
  const result = await pool.query<{ pending: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM orders WHERE state IN ('creating', 'open') OR (state = 'reconciliation_required' AND checkout_session_id IS NOT NULL)) AS pending",
  );
  return result.rows[0]?.pending === true;
}

export async function countOrderAlerts(
  pool: Pick<Pool, "query">,
): Promise<number> {
  const result = await pool.query<{ total: number }>(
    "SELECT count(*)::int AS total FROM orders WHERE state = 'reconciliation_required' OR dispute_state = 'needs_response' OR reconciliation_reason IS NOT NULL",
  );
  const total = Number(result.rows[0]?.total ?? 0);
  return Number.isSafeInteger(total) && total > 0 ? total : 0;
}

export function createReconcileScheduler(
  options: ReconcileSchedulerOptions,
): ReconcileScheduler {
  const { intervalSeconds, pool, reconcile, hasPendingWork } = options;
  if (
    !Number.isInteger(intervalSeconds) ||
    (intervalSeconds !== 0 && (intervalSeconds < 60 || intervalSeconds > 3600))
  ) {
    throw new ConfigurationError(INTERVAL_ERROR_MESSAGE);
  }
  const now = options.now ?? Date.now;
  const onError =
    options.onError ??
    (() => {
      console.error("Checkout reconciliation tick failed.");
    });
  const defaultBackoffMs =
    intervalSeconds === 0
      ? 0
      : Math.min(
          Math.max(intervalSeconds * 2_000, 600_000),
          Math.max(intervalSeconds * 1_000, 1_800_000),
        );
  const idleBackoffMs =
    options.idleBackoffMs === undefined
      ? defaultBackoffMs
      : Math.max(0, options.idleBackoffMs);

  let running = false;
  let cleanSince: number | null = null;
  let cleanActivityVersion = -1;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function runOnce(): Promise<ReconcileTickOutcome> {
    if (running) return { status: "skipped_overlap" };
    const seenActivity = getActivityVersion();
    if (
      cleanSince !== null &&
      idleBackoffMs > 0 &&
      seenActivity === cleanActivityVersion &&
      now() - cleanSince < idleBackoffMs
    ) {
      return { status: "idle" };
    }
    running = true;
    try {
      let sawPendingFromProbe = false;
      if (hasPendingWork) {
        const pending = await hasPendingWork();
        if (!pending) {
          cleanSince = now();
          cleanActivityVersion = seenActivity;
          return { status: "idle" };
        }
        sawPendingFromProbe = true;
      }
      const client = await pool.connect();
      let locked = false;
      let discard = false;
      try {
        let lockResult: { rows: Array<{ locked?: boolean }> };
        try {
          lockResult = await client.query<{ locked: boolean }>(
            ADVISORY_LOCK_SQL,
          );
        } catch (lockError) {
          // A query timeout can reject after PostgreSQL acquired the session lock;
          // destroy the connection rather than returning a potentially locked client.
          discard = true;
          throw lockError;
        }
        locked = lockResult.rows[0]?.locked === true;
        if (!locked) return { status: "locked" };
        const summary = await reconcile();
        const noProgressQuarantineOnly =
          summary.checked > 0 &&
          summary.settled === 0 &&
          summary.pending === 0 &&
          summary.failed === 0 &&
          summary.quarantined === summary.checked;
        if (
          (!sawPendingFromProbe &&
            summary.checked === 0 &&
            summary.failed === 0) ||
          noProgressQuarantineOnly
        ) {
          cleanSince = now();
          cleanActivityVersion = seenActivity;
        } else {
          cleanSince = null;
        }
        return { status: "completed", summary };
      } finally {
        if (locked) {
          try {
            const unlockResult = await client.query<{
              unlocked?: boolean;
              pg_advisory_unlock?: boolean;
            }>(ADVISORY_UNLOCK_SQL);
            const row = unlockResult?.rows?.[0];
            if (row?.unlocked === false || row?.pg_advisory_unlock === false) {
              discard = true;
            }
          } catch {
            discard = true;
          }
        }
        client.release(discard);
      }
    } catch (error) {
      cleanSince = null;
      onError(error);
      return { status: "error" };
    } finally {
      running = false;
    }
  }

  if (intervalSeconds > 0) {
    timer = setInterval(() => {
      void runOnce();
    }, intervalSeconds * 1000);
    timer.unref();
  }

  return {
    runOnce,
    stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
