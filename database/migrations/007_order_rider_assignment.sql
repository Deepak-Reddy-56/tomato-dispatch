ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS assigned_rider_id UUID REFERENCES actors(id);

CREATE INDEX IF NOT EXISTS orders_assigned_rider_status_idx
    ON orders (assigned_rider_id, status)
    WHERE assigned_rider_id IS NOT NULL;
