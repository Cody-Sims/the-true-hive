CREATE TABLE product_lines (
  line_key text PRIMARY KEY CHECK (line_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 160),
  base_summary text NOT NULL DEFAULT '' CHECK (char_length(base_summary) <= 500),
  base_description text NOT NULL DEFAULT '' CHECK (char_length(base_description) <= 4000),
  category text NOT NULL DEFAULT 'soap' CHECK (category IN ('soap', 'honey', 'candles', 'gifts')),
  base_recipe_template jsonb CHECK (
    base_recipe_template IS NULL OR (
      jsonb_typeof(base_recipe_template) = 'object'
      AND octet_length(base_recipe_template::text) <= 32768
    )
  ),
  display_order integer NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  active boolean NOT NULL DEFAULT true,
  published boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION valid_product_merchandising(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE
    WHEN jsonb_typeof(value) = 'object'
      AND octet_length(value::text) <= 8192
      AND value - ARRAY['badge', 'hook', 'story', 'notes', 'scores']::text[] = '{}'::jsonb
    THEN
      (NOT (value ? 'badge') OR (
        jsonb_typeof(value->'badge') = 'string'
        AND char_length(btrim(value->>'badge')) BETWEEN 1 AND 80
      ))
      AND (NOT (value ? 'hook') OR (
        jsonb_typeof(value->'hook') = 'string'
        AND char_length(btrim(value->>'hook')) BETWEEN 1 AND 300
      ))
      AND (NOT (value ? 'story') OR (
        jsonb_typeof(value->'story') = 'string'
        AND char_length(btrim(value->>'story')) BETWEEN 1 AND 2000
      ))
      AND (NOT (value ? 'notes') OR (
        CASE WHEN jsonb_typeof(value->'notes') = 'array' THEN
          jsonb_array_length(value->'notes') <= 10
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(value->'notes') AS note
            WHERE jsonb_typeof(note) <> 'string'
              OR char_length(btrim(note #>> '{}')) NOT BETWEEN 1 AND 100
          )
        ELSE false END
      ))
      AND (NOT (value ? 'scores') OR (
        CASE WHEN jsonb_typeof(value->'scores') = 'array' THEN
          jsonb_array_length(value->'scores') = 3
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(value->'scores') AS score
            WHERE CASE WHEN jsonb_typeof(score) = 'number' THEN
              (score #>> '{}')::numeric < 0
              OR (score #>> '{}')::numeric > 100
              OR (score #>> '{}')::numeric <> trunc((score #>> '{}')::numeric)
            ELSE true END
          )
        ELSE false END
      ))
    ELSE false
  END
$$;

ALTER TABLE products
  ADD COLUMN line_key text REFERENCES product_lines(line_key) ON DELETE RESTRICT,
  ADD COLUMN scent_label text CHECK (
    scent_label IS NULL OR (btrim(scent_label) <> '' AND char_length(scent_label) <= 120)
  ),
  ADD COLUMN merchandising jsonb CHECK (
    merchandising IS NULL OR valid_product_merchandising(merchandising)
  );

CREATE TABLE customer_accounts (
  customer_id uuid PRIMARY KEY,
  email_normalized text NOT NULL UNIQUE CHECK (
    btrim(email_normalized) <> ''
    AND email_normalized = lower(btrim(email_normalized))
    AND char_length(email_normalized) <= 320
  ),
  email_hash char(64) NOT NULL UNIQUE CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  alias_guard_hash char(64) NOT NULL CHECK (alias_guard_hash ~ '^[0-9a-f]{64}$'),
  display_first_name text CHECK (
    display_first_name IS NULL OR (
      btrim(display_first_name) <> '' AND char_length(display_first_name) <= 60
    )
  ),
  referral_code text NOT NULL UNIQUE CHECK (referral_code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
  is_ambassador boolean NOT NULL DEFAULT false,
  points_balance integer NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sample_distributions (
  sample_id uuid PRIMARY KEY,
  sample_code text NOT NULL UNIQUE CHECK (sample_code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
  variant_key text NOT NULL REFERENCES product_variants(variant_key) ON DELETE RESTRICT,
  location_key text NOT NULL REFERENCES inventory_locations(location_key) ON DELETE RESTRICT,
  batch_id uuid REFERENCES production_batches(batch_id) ON DELETE RESTRICT,
  quantity integer NOT NULL CHECK (quantity >= 1 AND quantity <= 100),
  unit_cogs_minor integer CHECK (unit_cogs_minor IS NULL OR unit_cogs_minor >= 0),
  recipient_alias text CHECK (recipient_alias IS NULL OR char_length(recipient_alias) <= 120),
  ambassador_customer_id uuid REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  actor_key text NOT NULL CHECK (btrim(actor_key) <> '' AND char_length(actor_key) <= 128),
  operation_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sample_feedback (
  feedback_id uuid PRIMARY KEY,
  sample_id uuid REFERENCES sample_distributions(sample_id) ON DELETE RESTRICT,
  product_key text NOT NULL REFERENCES products(product_key) ON DELETE RESTRICT,
  variant_key text REFERENCES product_variants(variant_key) ON DELETE RESTRICT,
  wash_method text NOT NULL CHECK (
    wash_method IN ('direct_skin', 'washcloth_rag', 'loofah_sponge', 'hand_wash', 'mixed')
  ),
  days_lasted integer NOT NULL CHECK (days_lasted >= 1 AND days_lasted <= 365),
  washes_lasted integer NOT NULL CHECK (washes_lasted >= 1 AND washes_lasted <= 1000),
  storage_method text NOT NULL CHECK (
    storage_method IN ('draining_dish', 'wet_ledge', 'sink_edge', 'other')
  ),
  comfort_score smallint NOT NULL CHECK (comfort_score BETWEEN 1 AND 10),
  lather_score smallint NOT NULL CHECK (lather_score BETWEEN 1 AND 10),
  scent_score smallint NOT NULL CHECK (scent_score BETWEEN 1 AND 10),
  overall_score smallint NOT NULL CHECK (overall_score BETWEEN 1 AND 10),
  would_buy text NOT NULL CHECK (would_buy IN ('yes', 'maybe', 'no')),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  received_free_sample boolean NOT NULL DEFAULT false,
  public_quote_consent boolean NOT NULL DEFAULT false,
  submitter_customer_id uuid REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX sample_feedback_sample_unique
  ON sample_feedback (sample_id)
  WHERE sample_id IS NOT NULL;

CREATE TABLE promotions (
  promo_key text PRIMARY KEY CHECK (promo_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  code text UNIQUE CHECK (code IS NULL OR code ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 160),
  kind text NOT NULL CHECK (kind IN ('percent_off', 'fixed_off', 'bundle_fixed_price')),
  percent_bps integer CHECK (percent_bps IS NULL OR (percent_bps >= 1 AND percent_bps <= 10000)),
  amount_minor integer CHECK (amount_minor IS NULL OR amount_minor >= 1),
  bundle_qty integer CHECK (bundle_qty IS NULL OR (bundle_qty >= 2 AND bundle_qty <= 50)),
  bundle_price_minor integer CHECK (bundle_price_minor IS NULL OR bundle_price_minor >= 50),
  eligible_category text CHECK (
    eligible_category IS NULL OR eligible_category IN ('soap', 'honey', 'candles', 'gifts')
  ),
  eligible_line_key text REFERENCES product_lines(line_key) ON DELETE RESTRICT,
  max_discount_minor integer CHECK (max_discount_minor IS NULL OR max_discount_minor >= 1),
  first_order_only boolean NOT NULL DEFAULT false,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions >= 1),
  redemption_count integer NOT NULL DEFAULT 0 CHECK (redemption_count >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT promotions_kind_fields_check CHECK (
    (kind = 'percent_off'
      AND percent_bps IS NOT NULL
      AND amount_minor IS NULL
      AND bundle_qty IS NULL
      AND bundle_price_minor IS NULL)
    OR (kind = 'fixed_off'
      AND amount_minor IS NOT NULL
      AND percent_bps IS NULL
      AND bundle_qty IS NULL
      AND bundle_price_minor IS NULL)
    OR (kind = 'bundle_fixed_price'
      AND bundle_qty IS NOT NULL
      AND bundle_price_minor IS NOT NULL
      AND percent_bps IS NULL
      AND amount_minor IS NULL)
  ),
  CONSTRAINT promotions_window_check CHECK (
    starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at
  ),
  CONSTRAINT promotions_redemptions_bound_check CHECK (
    max_redemptions IS NULL OR redemption_count <= max_redemptions
  )
);

CREATE TABLE reward_vouchers (
  voucher_id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{3,39}$'),
  customer_id uuid NOT NULL REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (
    source IN ('loyalty_500', 'referral_reward', 'feedback_promo', 'admin_comp')
  ),
  kind text NOT NULL CHECK (kind IN ('free_bar', 'percent_off')),
  max_value_minor integer CHECK (max_value_minor IS NULL OR max_value_minor >= 1),
  percent_bps integer CHECK (percent_bps IS NULL OR (percent_bps >= 1 AND percent_bps <= 10000)),
  state text NOT NULL DEFAULT 'active' CHECK (
    state IN ('active', 'reserved', 'redeemed', 'voided', 'expired')
  ),
  reserved_order_key uuid REFERENCES orders(order_key) ON DELETE RESTRICT,
  redeemed_order_key uuid REFERENCES orders(order_key) ON DELETE RESTRICT,
  source_order_key uuid REFERENCES orders(order_key) ON DELETE RESTRICT,
  expires_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT reward_vouchers_kind_fields_check CHECK (
    (kind = 'free_bar' AND max_value_minor IS NOT NULL AND percent_bps IS NULL)
    OR (kind = 'percent_off' AND percent_bps IS NOT NULL)
  ),
  CONSTRAINT reward_vouchers_state_orders_check CHECK (
    (state = 'active' AND reserved_order_key IS NULL AND redeemed_order_key IS NULL)
    OR (state = 'reserved' AND reserved_order_key IS NOT NULL AND redeemed_order_key IS NULL)
    OR (state = 'redeemed'
      AND redeemed_order_key IS NOT NULL
      AND (reserved_order_key IS NULL OR reserved_order_key = redeemed_order_key))
    OR (state IN ('voided', 'expired') AND reserved_order_key IS NULL AND redeemed_order_key IS NULL)
  )
);

CREATE TABLE referral_attributions (
  referral_id uuid PRIMARY KEY,
  referrer_customer_id uuid NOT NULL REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  referred_customer_id uuid NOT NULL REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  order_key uuid NOT NULL UNIQUE REFERENCES orders(order_key) ON DELETE RESTRICT,
  referral_code text NOT NULL CHECK (referral_code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'),
  state text NOT NULL CHECK (
    state IN ('qualified', 'reward_issued', 'voided_refund', 'rejected_fraud')
  ),
  reward_voucher_id uuid REFERENCES reward_vouchers(voucher_id) ON DELETE RESTRICT,
  rejection_reason text CHECK (rejection_reason IS NULL OR char_length(rejection_reason) <= 255),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (referrer_customer_id <> referred_customer_id),
  CONSTRAINT referral_attributions_reward_state_check CHECK (
    (state <> 'reward_issued' OR reward_voucher_id IS NOT NULL)
    AND (state <> 'rejected_fraud' OR reward_voucher_id IS NULL)
  )
);

CREATE TABLE loyalty_ledger (
  entry_id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  points_delta integer NOT NULL CHECK (points_delta <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  entry_type text NOT NULL CHECK (entry_type IN (
    'order_earn', 'stand_sale_earn', 'feedback_bonus', 'welcome_bonus',
    'voucher_redeem', 'refund_clawback', 'admin_adjustment'
  )),
  order_key uuid REFERENCES orders(order_key) ON DELETE RESTRICT,
  stand_sale_id uuid REFERENCES stand_sales(sale_id) ON DELETE RESTRICT,
  feedback_id uuid REFERENCES sample_feedback(feedback_id) ON DELETE RESTRICT,
  voucher_id uuid REFERENCES reward_vouchers(voucher_id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL UNIQUE,
  reason text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT loyalty_ledger_entry_direction_check CHECK (
    (entry_type IN ('order_earn', 'stand_sale_earn', 'feedback_bonus', 'welcome_bonus')
      AND points_delta > 0)
    OR (entry_type IN ('voucher_redeem', 'refund_clawback') AND points_delta < 0)
    OR (entry_type = 'admin_adjustment' AND points_delta <> 0)
  )
);

CREATE UNIQUE INDEX loyalty_ledger_order_entry_unique
  ON loyalty_ledger (order_key, entry_type)
  WHERE order_key IS NOT NULL AND entry_type IN ('order_earn', 'refund_clawback');

CREATE UNIQUE INDEX loyalty_ledger_feedback_bonus_unique
  ON loyalty_ledger (feedback_id)
  WHERE feedback_id IS NOT NULL AND entry_type = 'feedback_bonus';

CREATE UNIQUE INDEX loyalty_ledger_stand_sale_earn_unique
  ON loyalty_ledger (stand_sale_id)
  WHERE stand_sale_id IS NOT NULL AND entry_type = 'stand_sale_earn';

CREATE TABLE growth_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  loyalty_enabled boolean NOT NULL DEFAULT false,
  points_per_bar integer NOT NULL DEFAULT 100 CHECK (points_per_bar BETWEEN 1 AND 10000),
  points_for_free_bar integer NOT NULL DEFAULT 500 CHECK (points_for_free_bar BETWEEN 1 AND 100000),
  feedback_bonus_points integer NOT NULL DEFAULT 50 CHECK (feedback_bonus_points BETWEEN 0 AND 10000),
  referrals_enabled boolean NOT NULL DEFAULT false,
  referred_discount_bps integer NOT NULL DEFAULT 2500 CHECK (referred_discount_bps BETWEEN 100 AND 5000),
  min_qualifying_referral_minor integer NOT NULL DEFAULT 0 CHECK (min_qualifying_referral_minor >= 0),
  max_referral_rewards_per_month integer NOT NULL DEFAULT 10 CHECK (max_referral_rewards_per_month BETWEEN 1 AND 1000),
  free_bar_max_value_minor integer NOT NULL DEFAULT 1200 CHECK (free_bar_max_value_minor BETWEEN 100 AND 10000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO growth_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

ALTER TABLE inventory_movements
  ADD COLUMN movement_type text NOT NULL DEFAULT 'adjustment' CHECK (movement_type IN (
    'adjustment', 'order_pickup', 'stand_sale', 'batch_output',
    'curing_discard', 'gifted_sample', 'referral_redemption', 'loyalty_redemption'
  )),
  ADD COLUMN sample_id uuid REFERENCES sample_distributions(sample_id) ON DELETE RESTRICT,
  ADD COLUMN voucher_id uuid REFERENCES reward_vouchers(voucher_id) ON DELETE RESTRICT,
  DROP CONSTRAINT inventory_movements_single_source,
  ADD CONSTRAINT inventory_movements_single_source CHECK (
    num_nonnulls(batch_id, sale_id, sample_id, voucher_id) <= 1
  );

ALTER TABLE orders
  ADD COLUMN customer_id uuid REFERENCES customer_accounts(customer_id) ON DELETE RESTRICT,
  ADD COLUMN applied_promotion_key text REFERENCES promotions(promo_key) ON DELETE RESTRICT,
  ADD COLUMN applied_voucher_id uuid REFERENCES reward_vouchers(voucher_id) ON DELETE RESTRICT,
  ADD COLUMN applied_referral_code text CHECK (
    applied_referral_code IS NULL OR applied_referral_code ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'
  );

CREATE FUNCTION prevent_growth_history_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Growth and loyalty history is append-only';
END;
$$;

DO $$
DECLARE ledger text;
BEGIN
  FOREACH ledger IN ARRAY ARRAY[
    'sample_distributions', 'sample_feedback', 'loyalty_ledger'
  ] LOOP
    EXECUTE format('CREATE TRIGGER growth_append_only BEFORE UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION prevent_growth_history_changes()', ledger);
    EXECUTE format('CREATE TRIGGER growth_no_truncate BEFORE TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION prevent_growth_history_changes()', ledger);
  END LOOP;
END;
$$;

CREATE INDEX products_line_key_idx ON products(line_key) WHERE line_key IS NOT NULL;
CREATE INDEX customer_accounts_alias_guard_idx ON customer_accounts(alias_guard_hash);
CREATE INDEX customer_accounts_ambassadors_idx ON customer_accounts(created_at DESC) WHERE is_ambassador;
CREATE INDEX sample_distributions_variant_created_idx ON sample_distributions(variant_key, created_at DESC);
CREATE INDEX sample_distributions_batch_idx ON sample_distributions(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX sample_distributions_ambassador_idx ON sample_distributions(ambassador_customer_id, created_at DESC)
  WHERE ambassador_customer_id IS NOT NULL;
CREATE INDEX sample_feedback_product_created_idx ON sample_feedback(product_key, created_at DESC);
CREATE INDEX sample_feedback_submitter_idx ON sample_feedback(submitter_customer_id, created_at DESC)
  WHERE submitter_customer_id IS NOT NULL;
CREATE INDEX reward_vouchers_customer_state_idx ON reward_vouchers(customer_id, state, created_at DESC);
CREATE INDEX reward_vouchers_source_order_idx ON reward_vouchers(source_order_key)
  WHERE source_order_key IS NOT NULL;
CREATE INDEX reward_vouchers_reserved_order_idx ON reward_vouchers(reserved_order_key)
  WHERE reserved_order_key IS NOT NULL;
CREATE INDEX referral_attributions_referrer_created_idx ON referral_attributions(referrer_customer_id, created_at DESC);
CREATE INDEX referral_attributions_referred_idx ON referral_attributions(referred_customer_id);
CREATE UNIQUE INDEX referral_attributions_voucher_unique ON referral_attributions(reward_voucher_id)
  WHERE reward_voucher_id IS NOT NULL;
CREATE INDEX loyalty_ledger_customer_created_idx ON loyalty_ledger(customer_id, created_at DESC, entry_id DESC);
CREATE INDEX inventory_movements_sample_idx ON inventory_movements(sample_id) WHERE sample_id IS NOT NULL;
CREATE INDEX inventory_movements_voucher_idx ON inventory_movements(voucher_id) WHERE voucher_id IS NOT NULL;
CREATE INDEX orders_customer_created_idx ON orders(customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX orders_applied_promotion_idx ON orders(applied_promotion_key) WHERE applied_promotion_key IS NOT NULL;
CREATE INDEX orders_applied_voucher_idx ON orders(applied_voucher_id) WHERE applied_voucher_id IS NOT NULL;

ALTER TABLE admin_operations DROP CONSTRAINT admin_operations_action_check;
ALTER TABLE admin_operations ADD CONSTRAINT admin_operations_action_check CHECK (action IN (
  'create_product', 'update_product', 'publish_product', 'archive_product',
  'restore_product', 'delete_product', 'delete_variant',
  'create_location', 'update_location', 'pickup', 'order_release', 'update_store_settings',
  'attach_product_photo', 'remove_product_photo',
  'create_pickup_site', 'update_pickup_site', 'update_pickup_settings',
  'book_pickup', 'request_pickup_help', 'revoke_pickup_access',
  'create_supply', 'update_supply', 'archive_supply', 'restore_supply', 'adjust_supply',
  'save_recipe', 'delete_recipe', 'record_batch', 'release_batch_curing', 'record_stand_sale',
  'line_create', 'line_update', 'line_delete',
  'sample_distribute', 'promotion_create', 'promotion_update',
  'ambassador_create', 'ambassador_update', 'growth_settings_update', 'loyalty_adjust'
));

REVOKE ALL ON product_lines, customer_accounts, sample_distributions, sample_feedback,
  promotions, reward_vouchers, referral_attributions, loyalty_ledger, growth_settings FROM PUBLIC;
