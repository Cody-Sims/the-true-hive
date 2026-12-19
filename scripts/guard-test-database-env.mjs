// Preload for `node --import`: blocks database tests unless TEST_DATABASE_URL
// is a disposable local test database.
import { assertLocalTestDatabase } from "./assert-local-test-database.mjs";

assertLocalTestDatabase(process.env["TEST_DATABASE_URL"]);
