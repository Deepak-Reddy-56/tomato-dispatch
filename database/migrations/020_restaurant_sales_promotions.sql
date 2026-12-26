-- Preserve the catalog base price. A promotion changes only the effective
-- checkout price until the server-controlled expiration time.
ALTER TABLE menu_items
  ADD COLUMN discount_percent smallint NOT NULL DEFAULT 0,
  ADD COLUMN discount_ends_at timestamptz,
  ADD CONSTRAINT menu_items_promotion_valid CHECK (
    (discount_percent = 0 AND discount_ends_at IS NULL)
    OR (discount_percent BETWEEN 1 AND 50 AND discount_ends_at IS NOT NULL
        AND price_cents::bigint * discount_percent >= 100)
  );

CREATE INDEX menu_items_active_promotion_idx
  ON menu_items (discount_percent DESC, discount_ends_at, id)
  WHERE active AND discount_percent > 0;

-- The sold price is already immutable. Record the undiscounted price for
-- new line items as well; legacy lines have no promotion history.
ALTER TABLE order_items
  ADD COLUMN base_unit_price_cents integer,
  ADD CONSTRAINT order_items_base_price_valid CHECK (
    base_unit_price_cents IS NULL OR base_unit_price_cents >= unit_price_cents
  );
