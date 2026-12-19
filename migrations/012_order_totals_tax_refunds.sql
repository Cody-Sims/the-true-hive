ALTER TABLE orders
  ADD COLUMN subtotal_minor integer,
  ADD COLUMN discount_minor integer NOT NULL DEFAULT 0,
  ADD COLUMN tax_minor integer NOT NULL DEFAULT 0,
  ADD COLUMN refunded_minor integer NOT NULL DEFAULT 0,
  ADD COLUMN payment_channel text NOT NULL DEFAULT 'stripe',
  ADD COLUMN customer_email_hash char(64),
  ADD COLUMN receipt_reference text,
  ADD COLUMN dispute_state text;

UPDATE orders
SET subtotal_minor = total_minor
WHERE subtotal_minor IS NULL;

ALTER TABLE orders
  ALTER COLUMN subtotal_minor SET NOT NULL,
  ADD CONSTRAINT orders_subtotal_minor_check CHECK (subtotal_minor > 0),
  ADD CONSTRAINT orders_discount_minor_check CHECK (
    discount_minor >= 0 AND discount_minor <= subtotal_minor
  ),
  ADD CONSTRAINT orders_tax_minor_check CHECK (tax_minor >= 0),
  ADD CONSTRAINT orders_refunded_minor_check CHECK (
    refunded_minor >= 0 AND refunded_minor <= total_minor
  ),
  ADD CONSTRAINT orders_payment_channel_check CHECK (
    payment_channel IN ('stripe', 'reward_voucher')
  ),
  ADD CONSTRAINT orders_customer_email_hash_check CHECK (
    customer_email_hash IS NULL OR customer_email_hash ~ '^[0-9a-f]{64}$'
  ),
  ADD CONSTRAINT orders_receipt_reference_check CHECK (
    receipt_reference IS NULL OR (
      btrim(receipt_reference) <> '' AND char_length(receipt_reference) <= 255
    )
  ),
  ADD CONSTRAINT orders_dispute_state_check CHECK (
    dispute_state IS NULL OR dispute_state IN (
      'needs_response', 'under_review', 'won', 'lost'
    )
  ),
  DROP CONSTRAINT orders_state_check,
  ADD CONSTRAINT orders_state_check CHECK (state IN (
    'creating', 'open', 'paid', 'expired', 'picked_up',
    'partially_refunded', 'refunded', 'cancelled', 'reconciliation_required'
  )),
  DROP CONSTRAINT orders_total_minor_check,
  ADD CONSTRAINT orders_total_minor_check CHECK (
    total_minor::bigint >= subtotal_minor::bigint - discount_minor::bigint
    AND total_minor::bigint <= subtotal_minor::bigint - discount_minor::bigint + tax_minor::bigint
    AND tax_minor <= total_minor
    AND total_minor <= 99999999
    AND (
      (payment_channel = 'stripe' AND total_minor >= 50)
      OR (payment_channel = 'reward_voucher' AND total_minor = 0)
    )
  );

CREATE OR REPLACE FUNCTION preserve_order_reserved_totals() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.subtotal_minor IS NULL AND NEW.discount_minor = 0 AND NEW.tax_minor = 0 THEN
      NEW.subtotal_minor := NEW.total_minor;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor
    OR NEW.discount_minor IS DISTINCT FROM OLD.discount_minor THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Order subtotal and discount are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_reserved_totals_guard
BEFORE INSERT OR UPDATE OF subtotal_minor, discount_minor ON orders
FOR EACH ROW EXECUTE FUNCTION preserve_order_reserved_totals();

ALTER TABLE products
  ADD COLUMN stripe_tax_code text CHECK (
    stripe_tax_code IS NULL OR stripe_tax_code ~ '^txcd_[0-9]{8}$'
  ),
  ADD COLUMN tax_behavior text CHECK (
    tax_behavior IS NULL OR tax_behavior IN ('exclusive', 'inclusive')
  );

ALTER TABLE admin_operations DROP CONSTRAINT admin_operations_action_check;
ALTER TABLE admin_operations ADD CONSTRAINT admin_operations_action_check CHECK (action IN (
  'create_product', 'update_product', 'publish_product', 'archive_product',
  'restore_product', 'delete_product', 'delete_variant',
  'create_location', 'update_location', 'pickup', 'order_release', 'update_store_settings',
  'attach_product_photo', 'remove_product_photo',
  'create_pickup_site', 'update_pickup_site', 'update_pickup_settings',
  'book_pickup', 'request_pickup_help', 'revoke_pickup_access',
  'create_supply', 'update_supply', 'archive_supply', 'restore_supply', 'adjust_supply',
  'save_recipe', 'delete_recipe', 'record_batch', 'release_batch_curing', 'record_stand_sale'
));
