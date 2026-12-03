CREATE TABLE supply_items (
  supply_key text PRIMARY KEY CHECK (supply_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  category text NOT NULL DEFAULT 'oil' CHECK (category IN (
    'oil', 'butter', 'wax', 'lye', 'liquid', 'fragrance', 'colorant', 'additive', 'packaging', 'other'
  )),
  preferred_unit text NOT NULL DEFAULT 'oz' CHECK (preferred_unit IN ('g', 'oz')),
  on_hand_mg bigint NOT NULL DEFAULT 0 CHECK (on_hand_mg BETWEEN 0 AND 100000000000),
  reorder_threshold_mg bigint NOT NULL DEFAULT 0 CHECK (reorder_threshold_mg BETWEEN 0 AND 100000000000),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  active boolean NOT NULL DEFAULT true,
  archived boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (NOT archived OR NOT active)
);

CREATE TABLE product_recipes (
  product_key text PRIMARY KEY REFERENCES products(product_key),
  yield_bars_per_loaf integer NOT NULL DEFAULT 10 CHECK (yield_bars_per_loaf BETWEEN 1 AND 500),
  standard_bar_oz numeric NOT NULL DEFAULT 4 CHECK (standard_bar_oz > 0 AND standard_bar_oz <= 352.739619),
  standard_bar_weight_mg bigint GENERATED ALWAYS AS (round(standard_bar_oz * 28349.523125)::bigint) STORED
    CHECK (standard_bar_weight_mg BETWEEN 1000 AND 10000000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE recipe_ingredients (
  product_key text NOT NULL REFERENCES product_recipes(product_key) ON DELETE CASCADE,
  supply_key text NOT NULL REFERENCES supply_items(supply_key),
  quantity_mg bigint NOT NULL CHECK (quantity_mg BETWEEN 1 AND 10000000000),
  entered_quantity numeric NOT NULL CHECK (entered_quantity > 0 AND entered_quantity <= 100000000000),
  entered_unit text NOT NULL CHECK (entered_unit IN ('g', 'oz', 'lb', 'kg')),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  PRIMARY KEY (product_key, supply_key)
);

ALTER TABLE product_variants
  ADD COLUMN recipe_bar_equivalent numeric NOT NULL DEFAULT 1
  CHECK (recipe_bar_equivalent > 0 AND recipe_bar_equivalent <= 1000);

CREATE TABLE production_batches (
  batch_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL UNIQUE,
  batch_code text NOT NULL UNIQUE CHECK (batch_code ~ '^[A-Z0-9][A-Z0-9-]{1,39}$'),
  product_key text NOT NULL REFERENCES products(product_key),
  location_key text NOT NULL REFERENCES inventory_locations(location_key),
  loaves integer NOT NULL CHECK (loaves BETWEEN 1 AND 10000),
  total_units integer NOT NULL CHECK (total_units BETWEEN 1 AND 1000000),
  recipe_revision integer NOT NULL CHECK (recipe_revision > 0),
  recipe_snapshot jsonb NOT NULL CHECK (jsonb_typeof(recipe_snapshot) = 'object'),
  curing_status text NOT NULL CHECK (curing_status IN ('immediate', 'curing', 'released')),
  curing_units integer NOT NULL DEFAULT 0 CHECK (curing_units BETWEEN 0 AND total_units),
  released_units integer NOT NULL DEFAULT 0 CHECK (released_units BETWEEN 0 AND total_units),
  discarded_units integer NOT NULL DEFAULT 0 CHECK (discarded_units BETWEEN 0 AND total_units),
  cure_target_date date,
  released_at timestamptz,
  released_by text CHECK (released_by IS NULL OR released_by ~ '^[a-zA-Z0-9._:-]{1,128}$'),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  actor_id text NOT NULL CHECK (actor_id ~ '^[a-zA-Z0-9._:-]{1,128}$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (curing_status = 'immediate' AND curing_units = 0 AND released_units = total_units AND discarded_units = 0)
    OR (curing_status = 'curing' AND curing_units > 0
      AND curing_units + released_units + discarded_units = total_units)
    OR (curing_status = 'released' AND curing_units = 0
      AND released_units + discarded_units = total_units AND released_at IS NOT NULL AND released_by IS NOT NULL)
  )
);

CREATE TABLE production_batch_outputs (
  batch_id uuid NOT NULL REFERENCES production_batches(batch_id),
  variant_key text NOT NULL REFERENCES product_variants(variant_key),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  bar_equivalent numeric NOT NULL CHECK (bar_equivalent > 0 AND bar_equivalent <= 1000),
  PRIMARY KEY (batch_id, variant_key)
);

CREATE TABLE production_batch_consumptions (
  batch_id uuid NOT NULL REFERENCES production_batches(batch_id),
  supply_key text NOT NULL REFERENCES supply_items(supply_key),
  quantity_mg bigint NOT NULL CHECK (quantity_mg BETWEEN 1 AND 100000000000),
  supply_name_snapshot text NOT NULL CHECK (length(btrim(supply_name_snapshot)) BETWEEN 1 AND 160),
  per_loaf_mg_snapshot bigint NOT NULL CHECK (per_loaf_mg_snapshot BETWEEN 1 AND 10000000000),
  PRIMARY KEY (batch_id, supply_key)
);

CREATE TABLE production_batch_releases (
  release_id uuid PRIMARY KEY,
  batch_id uuid NOT NULL REFERENCES production_batches(batch_id),
  operation_id uuid NOT NULL,
  variant_key text NOT NULL REFERENCES product_variants(variant_key),
  released_units integer NOT NULL CHECK (released_units BETWEEN 0 AND 1000000),
  discarded_units integer NOT NULL CHECK (discarded_units BETWEEN 0 AND 1000000),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (operation_id, variant_key),
  CHECK (released_units + discarded_units BETWEEN 1 AND 1000000),
  FOREIGN KEY (batch_id, variant_key) REFERENCES production_batch_outputs(batch_id, variant_key)
);

CREATE TABLE supply_movements (
  movement_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL,
  supply_key text NOT NULL REFERENCES supply_items(supply_key),
  movement_type text NOT NULL CHECK (movement_type IN ('initial_stock', 'restock', 'batch_consumption', 'correction', 'waste')),
  delta_mg bigint NOT NULL CHECK (delta_mg <> 0 AND delta_mg BETWEEN -100000000000 AND 100000000000),
  before_mg bigint NOT NULL CHECK (before_mg BETWEEN 0 AND 100000000000),
  after_mg bigint NOT NULL CHECK (after_mg BETWEEN 0 AND 100000000000),
  before_revision integer NOT NULL CHECK (before_revision > 0),
  after_revision integer NOT NULL CHECK (after_revision > 0),
  entered_quantity numeric CHECK (entered_quantity <> 0 AND entered_quantity BETWEEN -100000000000 AND 100000000000),
  entered_unit text CHECK (entered_unit IN ('g', 'oz', 'lb', 'kg')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  actor_id text NOT NULL CHECK (actor_id ~ '^[a-zA-Z0-9._:-]{1,128}$'),
  unit_cost_minor integer CHECK (unit_cost_minor >= 0),
  batch_id uuid REFERENCES production_batches(batch_id),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (operation_id, supply_key),
  CHECK (after_mg - before_mg = delta_mg),
  CHECK (after_revision::bigint = before_revision::bigint + 1),
  CHECK ((movement_type = 'batch_consumption') = (batch_id IS NOT NULL))
);

CREATE TABLE stand_sales (
  sale_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL UNIQUE,
  location_key text NOT NULL REFERENCES inventory_locations(location_key),
  sold_at timestamptz NOT NULL,
  channel text NOT NULL CHECK (channel IN ('farm_stand', 'farmers_market', 'in_person', 'other')),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai_text', 'ai_photo')),
  source_transcript text CHECK (length(source_transcript) <= 16000),
  actor_id text NOT NULL CHECK (actor_id ~ '^[a-zA-Z0-9._:-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE stand_sale_lines (
  sale_id uuid NOT NULL REFERENCES stand_sales(sale_id),
  variant_key text NOT NULL REFERENCES product_variants(variant_key),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_price_minor integer CHECK (unit_price_minor >= 0),
  sku text NOT NULL CHECK (length(sku) BETWEEN 1 AND 128),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 160),
  PRIMARY KEY (sale_id, variant_key)
);

ALTER TABLE inventory_movements
  ADD COLUMN batch_id uuid REFERENCES production_batches(batch_id),
  ADD COLUMN sale_id uuid REFERENCES stand_sales(sale_id),
  ADD CONSTRAINT inventory_movements_single_source CHECK (NOT (batch_id IS NOT NULL AND sale_id IS NOT NULL));

CREATE FUNCTION prevent_two_tier_history_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Two-tier inventory history is append-only';
END;
$$;

CREATE FUNCTION preserve_production_batch_provenance() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.batch_id, NEW.operation_id, NEW.batch_code, NEW.product_key,
         NEW.location_key, NEW.loaves, NEW.total_units, NEW.recipe_revision,
         NEW.recipe_snapshot, NEW.actor_id, NEW.created_at)
     IS DISTINCT FROM
     ROW(OLD.batch_id, OLD.operation_id, OLD.batch_code, OLD.product_key,
         OLD.location_key, OLD.loaves, OLD.total_units, OLD.recipe_revision,
         OLD.recipe_snapshot, OLD.actor_id, OLD.created_at) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Production batch provenance is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER production_batch_provenance_immutable
BEFORE UPDATE ON production_batches
FOR EACH ROW EXECUTE FUNCTION preserve_production_batch_provenance();

DO $$
DECLARE ledger text;
BEGIN
  FOREACH ledger IN ARRAY ARRAY[
    'supply_movements', 'production_batch_outputs', 'production_batch_consumptions',
    'production_batch_releases', 'stand_sales', 'stand_sale_lines'
  ] LOOP
    EXECUTE format('CREATE TRIGGER two_tier_append_only BEFORE UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION prevent_two_tier_history_changes()', ledger);
    EXECUTE format('CREATE TRIGGER two_tier_no_truncate BEFORE TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION prevent_two_tier_history_changes()', ledger);
  END LOOP;
END;
$$;

CREATE INDEX supply_movements_history_idx ON supply_movements(supply_key, created_at DESC, movement_id DESC);
CREATE INDEX production_batches_product_created_idx ON production_batches(product_key, created_at DESC);
CREATE INDEX production_batches_curing_idx ON production_batches(curing_status, cure_target_date, created_at DESC)
  WHERE curing_status = 'curing';
CREATE INDEX production_batch_releases_batch_idx ON production_batch_releases(batch_id, created_at DESC);
CREATE INDEX stand_sales_location_date_idx ON stand_sales(location_key, sold_at DESC, created_at DESC);
CREATE INDEX stand_sale_lines_variant_idx ON stand_sale_lines(variant_key, sale_id);

ALTER TABLE admin_operations DROP CONSTRAINT admin_operations_action_check;
ALTER TABLE admin_operations ADD CONSTRAINT admin_operations_action_check CHECK (action IN (
  'create_product', 'update_product', 'publish_product', 'archive_product',
  'restore_product', 'delete_product', 'delete_variant',
  'create_location', 'update_location', 'pickup', 'update_store_settings',
  'attach_product_photo', 'remove_product_photo',
  'create_pickup_site', 'update_pickup_site', 'update_pickup_settings',
  'book_pickup', 'request_pickup_help', 'revoke_pickup_access',
  'create_supply', 'update_supply', 'archive_supply', 'restore_supply', 'adjust_supply',
  'save_recipe', 'delete_recipe', 'record_batch', 'release_batch_curing', 'record_stand_sale'
));

REVOKE ALL ON supply_items, supply_movements, product_recipes, recipe_ingredients,
  production_batches, production_batch_outputs, production_batch_consumptions,
  production_batch_releases, stand_sales, stand_sale_lines FROM PUBLIC;
