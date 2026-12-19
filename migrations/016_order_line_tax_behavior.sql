-- Snapshot each reserved line's Stripe tax behavior.
--
-- Checkout verification must compare a paid session with the tax behavior used to create it,
-- not whatever the product says after an operator edits it. NULL means a legacy line: use the
-- product's current value. Additive and nullable; nothing is backfilled and no trigger,
-- constraint or privilege change is needed.

ALTER TABLE order_lines
  ADD COLUMN tax_behavior text CHECK (
    tax_behavior IS NULL OR tax_behavior IN ('exclusive', 'inclusive')
  );
