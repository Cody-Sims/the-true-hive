import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("feedback form keeps a per-tab draft without personal fields", async () => {
  const source = await read("src/client/feedback.ts");
  const list = source.match(/const draftFields = \[([\s\S]*?)\];/)?.[1] ?? "";
  assert.ok(source.includes("sessionStorage"));
  assert.ok(list.includes('"notes"') && list.includes('"overallScore"'));
  for (const name of ["email", "sampleCode", "receivedFreeSample"]) {
    assert.ok(!list.includes(`"${name}"`), `${name} must not be stored`);
  }
  assert.match(source, /storage\?\.removeItem\(draftKey\)/);
});
