import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync("src/client/workbench.ts", "utf8");

test("a successful product receipt refreshes the extra-field discard baseline", () => {
  const branch = source.slice(
    source.indexOf('addEventListener("admin:product-receipt"'),
  );
  const refresh = branch.indexOf(
    "baselineExtraFields = captureExtraBaseline()",
  );
  assert(refresh > 0);
  assert(refresh > branch.indexOf("baselineFields = Object.fromEntries("));
  assert(refresh < branch.indexOf("baseline = workbenchFingerprint(form)"));
});
