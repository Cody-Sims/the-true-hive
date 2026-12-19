-- Remember when Stripe needs dispute evidence by.
--
-- evidence_due_at comes from the dispute's evidence_details.due_by on charge.dispute.created/
-- updated/closed webhooks. It is NULL when no dispute needs a response and for every existing
-- order (nothing is backfilled). Additive and nullable; no trigger, constraint or privilege
-- change is needed. The migration owner role runs it; the runtime role keeps its existing
-- table-level privileges on orders, which cover the new column.

ALTER TABLE orders ADD COLUMN evidence_due_at timestamptz;
