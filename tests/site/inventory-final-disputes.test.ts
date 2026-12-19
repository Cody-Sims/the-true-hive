import test from "node:test";
import assert from "node:assert/strict";
import { evidenceDeadline } from "../../src/components/admin/order-detail.ts";
import { validateDispute } from "../../src/server/commerce/rules.ts";

const now = new Date("2026-12-19T12:00:00Z");
const inDays = (days: number) =>
  new Date(now.getTime() + days * 86_400_000).toISOString();

test("deadline shows store time and urgency only while a response is needed", () => {
  const soon = evidenceDeadline("needs_response", "2026-12-21T22:00:00Z", now)!;
  assert.equal(soon.text, "Respond by Dec 21, 5:00 PM (3 days left)");
  assert.equal(soon.tone, "warn");
  assert.equal(
    evidenceDeadline("needs_response", inDays(1.5), now)!.tone,
    "bad",
  );
  assert.equal(evidenceDeadline("needs_response", inDays(2), now)!.tone, "bad");
  assert.equal(
    evidenceDeadline("needs_response", inDays(7), now)!.tone,
    "warn",
  );
  assert.equal(
    evidenceDeadline("needs_response", inDays(8), now)!.tone,
    "neutral",
  );
  assert.match(
    evidenceDeadline("needs_response", inDays(0.5), now)!.text,
    /\(1 day left\)$/,
  );
  assert.match(
    evidenceDeadline("needs_response", inDays(-1), now)!.text,
    /\(past due\)$/,
  );
  for (const state of ["under_review", "won", "lost", null])
    assert.equal(evidenceDeadline(state, inDays(3), now), null);
  assert.equal(evidenceDeadline("needs_response", null, now), null);
  assert.equal(evidenceDeadline("needs_response", "garbage", now), null);
});

test("dispute receipts normalise or reject the evidence deadline", () => {
  const base = {
    eventId: "evt_1",
    eventType: "charge.dispute.created",
    paymentIntentId: "pi_1",
    disputeState: "needs_response",
  };
  assert.equal(
    validateDispute({ ...base, evidenceDueAt: "2026-12-25T00:00:00Z" })
      .evidenceDueAt,
    "2026-12-25T00:00:00.000Z",
  );
  assert.equal(
    validateDispute({ ...base, evidenceDueAt: null }).evidenceDueAt,
    null,
  );
  assert.equal("evidenceDueAt" in validateDispute(base), false);
  assert.throws(() => validateDispute({ ...base, evidenceDueAt: "nope" }));
});
