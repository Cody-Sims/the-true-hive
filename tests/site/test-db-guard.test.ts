import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertLocalTestDatabase,
  describeTestDatabaseProblem,
} from "../../scripts/assert-local-test-database.mjs";

const secret = "s3cretPassw0rd";
const allowed = [
  `postgresql://true_hive_test:${secret}@127.0.0.1:54329/true_hive_test`,
  `postgres://u:${secret}@localhost:5432/hive_test`,
  `postgresql://u:${secret}@[::1]:5432/true_hive_test`,
  "postgresql:///true_hive_test?host=/var/run/postgresql",
  "postgresql://%2Fvar%2Frun%2Fpostgresql/true_hive_test",
];
const refused = [
  `postgresql://u:${secret}@ep-cool-123.us-east-2.aws.neon.tech/true_hive_test`,
  `postgresql://u:${secret}@ep-cool-123-pooler.neon.tech/neondb?sslmode=require`,
  `postgresql://u:${secret}@true-hive-uat.hosted.app/true_hive_test`,
  `postgresql://u:${secret}@127.0.0.1:5432/true_hive_uat`,
  `postgresql://u:${secret}@localhost/true_hive_prod`,
  `postgresql://u:${secret}@127.0.0.1.evil.example.com/true_hive_test`,
  `postgresql://127.0.0.1:${secret}@db.example.com/true_hive_test`,
  `postgresql:///true_hive_test?host=db.example.com`,
  `https://127.0.0.1/true_hive_test`,
  "not a url",
  "",
  "   ",
  undefined,
];

test("local disposable test databases are accepted", () => {
  for (const url of allowed) assert.equal(assertLocalTestDatabase(url), url);
});

test("hosted, non-test and missing databases are refused without leaking the URL", () => {
  for (const url of refused) {
    assert.notEqual(describeTestDatabaseProblem(url), null, String(url));
    assert.throws(
      () => assertLocalTestDatabase(url),
      (error: Error) => {
        assert.match(error.message, /Refusing to run destructive/);
        assert.ok(!error.message.includes(secret));
        assert.ok(!error.message.includes("neon.tech"));
        assert.ok(!error.message.includes("hosted.app"));
        return true;
      },
    );
  }
});
