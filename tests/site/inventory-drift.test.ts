import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  analyze,
  compare,
  toBaseline,
} from "../../scripts/check-inventory-drift.mjs";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const script = path.join(repoRoot, "scripts/check-inventory-drift.mjs");
const cacheDir = path.join(repoRoot, "node_modules/.cache");

function fixture(css: string) {
  mkdirSync(cacheDir, { recursive: true });
  const root = mkdtempSync(path.join(cacheDir, "inventory-drift-"));
  mkdirSync(path.join(root, "src/styles"), { recursive: true });
  writeFileSync(path.join(root, "src/styles/admin.css"), css);
  return root;
}

test("strict drift check reports a new hex as NEW and allows token use", async () => {
  const { spawnSync } = await import("node:child_process");
  const root = fixture(".a { color: var(--inv-text); background: #111111; }\n");
  try {
    const baselinePath = path.join(root, "baseline.json");
    writeFileSync(baselinePath, JSON.stringify(toBaseline(analyze(root))));
    const run = (strict: boolean) =>
      spawnSync(
        process.execPath,
        [
          script,
          "--root",
          root,
          "--baseline",
          baselinePath,
          "--json",
          ...(strict ? ["--strict"] : []),
        ],
        { encoding: "utf8" },
      );

    assert.equal(run(true).status, 0);

    writeFileSync(
      path.join(root, "src/styles/admin.css"),
      ".a { color: var(--inv-text); background: #111111; }\n.b { color: #123456; border-color: var(--inv-line); }\n",
    );
    const strict = run(true);
    assert.equal(strict.status, 1);
    const report = JSON.parse(strict.stdout);
    assert.deepEqual(report.new, ["R1|src/styles/admin.css|.b|#123456"]);
    assert.equal(run(false).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a baselined violation moved to a new selector is NEW", () => {
  const root = fixture(".a { border-radius: 7px; }\n");
  try {
    const baseline = toBaseline(analyze(root));
    writeFileSync(
      path.join(root, "src/styles/admin.css"),
      ".c { border-radius: 7px; }\n",
    );
    const { added, removed } = compare(analyze(root), baseline);
    assert.deepEqual(added, ["R3|src/styles/admin.css|.c|7px"]);
    assert.deepEqual(removed, ["R3|src/styles/admin.css|.a|7px"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
