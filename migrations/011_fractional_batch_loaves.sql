ALTER TABLE production_batches
  ALTER COLUMN loaves TYPE numeric(10,3) USING loaves::numeric(10,3),
  DROP CONSTRAINT IF EXISTS production_batches_loaves_check,
  ADD CONSTRAINT production_batches_loaves_check CHECK (loaves > 0 AND loaves <= 10000);
