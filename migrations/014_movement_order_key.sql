-- Link order-driven inventory movements to the order that caused them.
--
-- inventory_movements.order_key is NULL for every movement that is not driven by an order
-- (manual adjustments, batch output, stand sales, gifted samples). New order pickups, voucher
-- redemptions and order write-offs set it from application code.
--
-- Existing rows need a one-time backfill, but inventory_movements is protected by the
-- inventory_history_append_only trigger (001), which rejects every UPDATE. The grant model
-- cannot be relaxed (the runtime role never receives UPDATE), so this migration runs as the
-- table owner inside the migration transaction, disables ONLY that one trigger, sets order_key
-- on verified rows, and re-enables the trigger before COMMIT. ALTER TABLE ... DISABLE TRIGGER is
-- transactional, so no other session ever sees the table without the trigger, and a failure
-- rolls everything back, including the column. The UPDATE only ever changes order_key from
-- NULL; delta, reason, stock before/after values and timestamps are never rewritten.
--
-- A row is linked only when ALL of these hold, so a hand-typed adjustment reason cannot be
-- mistaken for an order movement:
--   * the reason has the exact system template written by orders.ts
--     ("Order pickup <uuid>; operation <uuid>" or "Order write-off <uuid>: ...");
--   * the order exists at the same location and contains the movement's variant;
--   * the movement delta is exactly the negative of that order line's quantity;
--   * the movement is not already tied to a batch, stand sale or gifted sample.
-- The statement is idempotent (it only touches rows whose order_key IS NULL).

ALTER TABLE inventory_movements
  ADD COLUMN order_key uuid REFERENCES orders(order_key) ON DELETE RESTRICT,
  ADD CONSTRAINT inventory_movements_order_source CHECK (
    order_key IS NULL OR num_nonnulls(batch_id, sale_id, sample_id) = 0
  );

CREATE INDEX inventory_movements_order_idx
  ON inventory_movements(order_key, created_at DESC) WHERE order_key IS NOT NULL;
CREATE INDEX inventory_movements_created_idx
  ON inventory_movements(created_at DESC, operation_id DESC);
CREATE INDEX admin_operations_resource_idx ON admin_operations(resource_key, action);

ALTER TABLE inventory_movements DISABLE TRIGGER inventory_history_append_only;

UPDATE inventory_movements AS m
SET order_key = parsed.order_key
FROM (
  SELECT operation_id,
    (regexp_match(
      reason,
      '^Order (?:pickup|write-off) ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:;|:) '
    ))[1]::uuid AS order_key
  FROM inventory_movements
  WHERE order_key IS NULL
    AND batch_id IS NULL AND sale_id IS NULL AND sample_id IS NULL
    AND movement_type IN ('adjustment', 'order_pickup', 'loyalty_redemption', 'referral_redemption')
    AND reason ~ '^Order (?:pickup|write-off) [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:;|:) '
) AS parsed
JOIN orders o ON o.order_key = parsed.order_key
JOIN order_lines l ON l.order_key = o.order_key
WHERE m.operation_id = parsed.operation_id
  AND m.order_key IS NULL
  AND m.location_key = o.location_key
  AND m.variant_key = l.variant_key
  AND m.delta = -l.quantity;

ALTER TABLE inventory_movements ENABLE TRIGGER inventory_history_append_only;
