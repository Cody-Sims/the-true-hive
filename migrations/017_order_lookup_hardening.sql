-- Harden the public customer order lookup (POST /api/pickup/lookup).
--
-- 1. orders_customer_email_hash_idx serves the lookup query, which reads only rows carrying the
--    supplied checkout email hash. Before this index every lookup scanned orders. The table is
--    small, so a plain CREATE INDEX (which briefly blocks writes) is fine inside the migration
--    transaction. On a large orders table, first create the same index by hand as the owner with
--    CREATE INDEX CONCURRENTLY orders_customer_email_hash_idx (identical definition, outside a
--    transaction); the IF NOT EXISTS below then makes this statement a no-op.
--
-- 2. pickup_lookup_attempts is a SHARED fixed-window counter so the email, reference and global
--    lookup budgets hold across application instances instead of per process. One row per
--    (bucket, window). `bucket` stores only a domain-separated SHA-256 hex digest computed by the
--    application; no raw email, order reference or IP address is ever written. Rows are only
--    useful for one window and are pruned opportunistically by the application, so the
--    window_start index exists for that bounded delete. There are no triggers and no foreign keys.
--
-- Migrations never hardcode role names: the runtime/admin role needs SELECT, INSERT, UPDATE and
-- DELETE on pickup_lookup_attempts, granted by the schema owner (docs/14, "Least-privilege
-- PostgreSQL grants for migration 017"). Without the grant the application degrades to its
-- in-process limiter and logs one warning; it never stops serving customers.

CREATE INDEX IF NOT EXISTS orders_customer_email_hash_idx
  ON orders(customer_email_hash, created_at DESC) WHERE customer_email_hash IS NOT NULL;

CREATE TABLE pickup_lookup_attempts (
  bucket text NOT NULL CHECK (bucket ~ '^[0-9a-f]{64}$'),
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (bucket, window_start)
);

CREATE INDEX pickup_lookup_attempts_window_idx ON pickup_lookup_attempts(window_start);
