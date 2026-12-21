import { createHash } from "node:crypto";
import { readRawMemberToken } from "../auth/member.ts";
import { PickupError } from "./rules.ts";

const BUDGET_CAP = 5000;

/**
 * Per-key fixed-window budget. When the table is full the oldest key is evicted: this only guards
 * session lookups against a single hammering client, so a flood of made-up keys can at worst reset
 * counters; it can never lock other members out the way one shared budget could.
 */
export function createMemberReadBudget(
  now: () => number = Date.now,
  maximum = 120,
  windowMs = 60_000,
): (key: string) => boolean {
  const buckets = new Map<string, { start: number; count: number }>();
  return (key) => {
    const time = now();
    let bucket = buckets.get(key);
    if (!bucket || time - bucket.start >= windowMs || time < bucket.start) {
      buckets.delete(key);
      if (buckets.size >= BUDGET_CAP)
        buckets.delete(buckets.keys().next().value!);
      bucket = { start: time, count: 0 };
      buckets.set(key, bucket);
    }
    if (bucket.count >= maximum) return false;
    bucket.count++;
    return true;
  };
}

/**
 * Gate in front of the member session lookup. A request without a well-formed member cookie is not
 * a member read and spends nothing; otherwise the budget is keyed by address and a hash of the
 * cookie, so one noisy client cannot exhaust it for everyone. The session itself is verified
 * once, by the caller.
 */
export function createMemberReadGuard(
  budget: (key: string) => boolean = createMemberReadBudget(),
  readToken: typeof readRawMemberToken = readRawMemberToken,
) {
  return (
    request: Request,
    siteOrigin: string,
    address: string | undefined,
  ): boolean => {
    const token = readToken(request, siteOrigin);
    if (!token) return false;
    const key = createHash("sha256")
      .update(`true-hive:member-read:v1:${address ?? ""}:${token}`)
      .digest("hex");
    if (!budget(key))
      throw new PickupError(
        429,
        "PICKUP_RATE_LIMITED",
        "Too many pickup requests. Retry in a minute.",
      );
    return true;
  };
}
