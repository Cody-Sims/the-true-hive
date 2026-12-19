import test from "node:test";
import assert from "node:assert/strict";
import { actorLabel } from "../../src/domain/actor-label.ts";

const hash = "9f".repeat(32);

test("actor ids become friendly labels and raw hashes are never the label", () => {
  assert.equal(actorLabel("operator:maker"), "Maker");
  assert.equal(actorLabel("operator:catalog-test"), "Catalog Test");
  assert.equal(actorLabel("operator:admin"), "Administrator");
  assert.equal(actorLabel(`fb-${hash}`), "Administrator");
  assert.equal(actorLabel(hash), "Administrator");
  assert.equal(actorLabel(`operator:${hash}`), "Administrator");
  assert.equal(actorLabel("system:stripe-webhook"), "System");
  assert.equal(actorLabel("webhook"), "System");
  assert.equal(actorLabel(""), "Unknown");
  assert.equal(actorLabel(null), "Unknown");
  for (const id of [`fb-${hash}`, hash, `weird-${hash}-x`, "x".repeat(128)])
    assert(!actorLabel(id).includes(hash.slice(0, 16)));
  assert(actorLabel("x".repeat(128)).length <= 32);
});
