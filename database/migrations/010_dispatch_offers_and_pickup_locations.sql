CREATE TABLE restaurant_locations (
    restaurant_id UUID PRIMARY KEY REFERENCES actors(id) ON DELETE CASCADE,
    latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE dispatch_outbox
    ADD COLUMN search_radius_km NUMERIC(5, 2) NOT NULL DEFAULT 2,
    ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN dispatch_completed_at TIMESTAMPTZ;

CREATE INDEX dispatch_outbox_due_idx
    ON dispatch_outbox (next_attempt_at, created_at)
    WHERE published_at IS NOT NULL AND dispatch_completed_at IS NULL;

CREATE TABLE dispatch_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    rider_id UUID NOT NULL REFERENCES actors(id),
    status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    responded_at TIMESTAMPTZ,
    CONSTRAINT dispatch_offers_order_rider_unique UNIQUE (order_id, rider_id)
);

CREATE UNIQUE INDEX dispatch_offers_one_pending_per_order_idx
    ON dispatch_offers (order_id)
    WHERE status = 'PENDING';

CREATE INDEX dispatch_offers_rider_pending_idx
    ON dispatch_offers (rider_id, created_at DESC)
    WHERE status = 'PENDING';
