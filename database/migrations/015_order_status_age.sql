-- Current-stage age is evidence for support and operational delay policies.
ALTER TABLE orders ADD COLUMN status_changed_at TIMESTAMPTZ;
UPDATE orders SET status_changed_at = created_at;
ALTER TABLE orders ALTER COLUMN status_changed_at SET DEFAULT now();
ALTER TABLE orders ALTER COLUMN status_changed_at SET NOT NULL;
